import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assertAllowedReleaseBranch,
  assertConsistentVersions,
  buildPostBumpSteps,
  buildPreflightSteps,
  captureFileSnapshots,
  computeNextVersion,
  detectVersionTargets,
  isAllowedReleaseBranch,
  parseLtsBranchMajor,
  parseSemver,
  readCargoPackageField,
  replaceCargoTomlVersion,
  replaceJsonTopLevelVersion,
  resolveCargoLockPath,
  resolveSafeOutputPath,
  restoreFileSnapshots,
  runRelease,
  runReleaseCli,
} from "../src/release.ts";
import {
  formatBumpCompletionMessages,
  listDirtyWorkingTreePaths,
  parsePorcelainStatusZ,
} from "../src/releaseGit.ts";

function runGitIn(cwd: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${new TextDecoder().decode(proc.stderr)}`,
    );
  }
  return new TextDecoder().decode(proc.stdout).trim();
}

function createTempRepo(prefix: string, initialBranch = "prime"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  runGitIn(dir, ["init", "-b", initialBranch]);
  runGitIn(dir, ["config", "user.name", "Test User"]);
  runGitIn(dir, ["config", "user.email", "test@example.com"]);
  return dir;
}

describe("release: parseSemver & computeNextVersion", () => {
  test("安定版からの major / minor / patch / pre 更新", () => {
    expect(computeNextVersion("1.2.3", "major")).toBe("2.0.0");
    expect(computeNextVersion("1.2.3", "minor")).toBe("1.3.0");
    expect(computeNextVersion("1.2.3", "patch")).toBe("1.2.4");
    expect(computeNextVersion("1.2.3", "pre")).toBe("1.2.4-pre.1");
    expect(computeNextVersion("1.2.3", "pre", "alpha")).toBe("1.2.4-alpha.1");
    expect(computeNextVersion("1.2.3", "release")).toBe("1.2.3");
  });

  test("プレリリース版からの major / minor / patch / pre 更新（Beluga 仕様準拠）", () => {
    expect(computeNextVersion("1.0.2-pre.1", "major")).toBe("2.0.0");
    expect(computeNextVersion("1.0.2-pre.1", "minor")).toBe("1.1.0");
    expect(computeNextVersion("1.0.2-pre.1", "patch")).toBe("1.0.2");
    expect(computeNextVersion("1.0.2-pre.1", "pre")).toBe("1.0.2-pre.2");
    expect(computeNextVersion("1.0.2-alpha.2", "pre", "beta")).toBe(
      "1.0.2-beta.1",
    );
    expect(computeNextVersion("1.0.2-canary.3", "pre")).toBe("1.0.2-canary.4");
  });

  test("--pre（startPrerelease）で 0.x から 1.0.0-pre.1 へ一発昇格し、minor / patch もプレリリースとして開始できる", () => {
    const pre = { startPrerelease: true };
    expect(computeNextVersion("0.1.1-pre.3", "major", undefined, pre)).toBe(
      "1.0.0-pre.1",
    );
    expect(computeNextVersion("0.1.0", "major", undefined, pre)).toBe(
      "1.0.0-pre.1",
    );
    expect(computeNextVersion("1.3.2-pre.6", "minor", undefined, pre)).toBe(
      "1.4.0-pre.1",
    );
    expect(computeNextVersion("1.3.2", "patch", undefined, pre)).toBe(
      "1.3.3-pre.1",
    );
    // 識別子は --pre-tag → 現在の識別子 → pre の順
    expect(computeNextVersion("0.2.0-alpha.2", "major", undefined, pre)).toBe(
      "1.0.0-alpha.1",
    );
    expect(computeNextVersion("0.2.0", "major", "rc", pre)).toBe("1.0.0-rc.1");
  });

  test("--pre は pre / release や、プレリリースからの patch とは組み合わせられない", () => {
    const pre = { startPrerelease: true };
    expect(() => computeNextVersion("1.0.0", "pre", undefined, pre)).toThrow();
    expect(() =>
      computeNextVersion("1.0.0", "release", undefined, pre),
    ).toThrow();
    expect(() =>
      computeNextVersion("1.0.0-pre.1", "patch", undefined, pre),
    ).toThrow();
  });

  test("不正なバージョン文字列はエラーを投げる", () => {
    expect(() => parseSemver("v1.0.0")).toThrow();
    expect(() => parseSemver("1.0")).toThrow();
  });

  test("不正な preTagOverride はエラーを投げる", () => {
    expect(() => computeNextVersion("1.0.0", "pre", "1beta")).toThrow();
    expect(() => computeNextVersion("1.0.0", "pre", "pre.1")).toThrow();
    expect(() => computeNextVersion("1.0.0", "pre", "--dry-run")).toThrow();
  });
});

describe("release: Cargo.toml 操作", () => {
  const sampleCargo = `[package]
name = "sample-crate"
version = "0.1.0"
edition = "2024"

[dependencies]
serde = { version = "1.0", features = ["derive"] }
`;

  test("[package] セクションの name と version を正確に読み取る", () => {
    expect(readCargoPackageField(sampleCargo, "name")).toBe("sample-crate");
    expect(readCargoPackageField(sampleCargo, "version")).toBe("0.1.0");
  });

  test("[package] セクションの version のみを書き換え依存側は変更しない", () => {
    const updated = replaceCargoTomlVersion(sampleCargo, "1.0.0-pre.1");
    expect(updated).toContain('version = "1.0.0-pre.1"');
    expect(updated).toContain('serde = { version = "1.0"');
  });

  test("インデント・単一引用符・末尾インラインコメントを保持したまま version を書き換える", () => {
    const customCargo = `[package]
  name = 'sample-crate'
  version = '0.2.0' # 自動更新対象
`;
    expect(readCargoPackageField(customCargo, "version")).toBe("0.2.0");
    const updated = replaceCargoTomlVersion(customCargo, "0.3.0");
    expect(updated).toBe(`[package]
  name = 'sample-crate'
  version = '0.3.0' # 自動更新対象
`);
  });
});

describe("release: JSON バージョン置換", () => {
  test("1 行配列やインデント・末尾改行を崩さずにトップレベルの version のみ更新する", () => {
    const sample = `{
  "productName": "Sample App",
  "version": "1.3.1",
  "bundle": {
    "targets": ["nsis", "deb", "rpm", "appimage"],
    "externalBin": ["binaries/ffmpeg"]
  }
}
`;
    const updated = replaceJsonTopLevelVersion(sample, "1.3.2-pre.1");
    expect(updated).toBe(`{
  "productName": "Sample App",
  "version": "1.3.2-pre.1",
  "bundle": {
    "targets": ["nsis", "deb", "rpm", "appimage"],
    "externalBin": ["binaries/ffmpeg"]
  }
}
`);
  });

  test("ネストされた version キーや値文字列に干渉せずトップレベルの version のみ更新する", () => {
    const sample = `{
  "description": "version",
  "dependencies": {
    "version": "0.0.1"
  },
  "version": "1.0.0"
}
`;
    const updated = replaceJsonTopLevelVersion(sample, "2.0.0");
    expect(updated).toContain('"description": "version"');
    expect(updated).toContain('"version": "0.0.1"');
    expect(updated).toContain('"version": "2.0.0"');
  });

  test("CRLF 改行コードを保持する", () => {
    const sample = '{\r\n  "name": "app",\r\n  "version": "1.0.0"\r\n}\r\n';
    const updated = replaceJsonTopLevelVersion(sample, "1.0.1");
    expect(updated).toBe(
      '{\r\n  "name": "app",\r\n  "version": "1.0.1"\r\n}\r\n',
    );
  });

  test("トップレベルに version が無い場合や文字列でない場合はエラーを投げる", () => {
    expect(() =>
      replaceJsonTopLevelVersion(
        '{ "nested": { "version": "1.0.0" } }',
        "2.0.0",
      ),
    ).toThrow();
    expect(() =>
      replaceJsonTopLevelVersion('{ "version": 123 }', "2.0.0"),
    ).toThrow();
  });
});

describe("release: buildPreflightSteps & assertConsistentVersions", () => {
  test("Tauri プロジェクトでは cargo test --lib が preflight に含まれる", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-preflight-"));
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "tauri-app",
          version: "1.0.0",
          scripts: { check: "bun check", test: "bun test" },
        }),
        "utf8",
      );
      mkdirSync(path.join(dir, "src-tauri"), { recursive: true });
      writeFileSync(
        path.join(dir, "src-tauri", "tauri.conf.json"),
        JSON.stringify({ version: "1.0.0" }),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src-tauri", "Cargo.toml"),
        '[package]\nname = "tauri-app"\nversion = "1.0.0"\n',
        "utf8",
      );

      const targets = detectVersionTargets(dir);
      const steps = buildPreflightSteps(dir, targets);
      expect(steps.map((s) => s.cmd.join(" "))).toEqual([
        "bun run check",
        "bun run test",
        "cargo fmt --check",
        "cargo clippy -- -D warnings",
        "cargo test --lib",
      ]);

      expect(assertConsistentVersions(targets)).toBe("1.0.0");

      // バージョン不整合時はエラー
      writeFileSync(
        path.join(dir, "src-tauri", "tauri.conf.json"),
        JSON.stringify({ version: "1.0.1" }),
        "utf8",
      );
      expect(() => assertConsistentVersions(targets)).toThrow(
        /バージョンが一致しません/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("release: Git 統合回帰テスト", () => {
  test("bump 時に CHANGELOG が新バージョン見出しで生成され、既存プレリリース識別子が defaultPreTag で上書きされない", () => {
    const dir = createTempRepo("toolkit-dev-release-bump-");
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify(
          {
            name: "sample-pkg",
            version: "1.0.0-alpha.1",
            toolkitDev: {
              release: {
                defaultPreTag: "pre",
                changelogFile: "README/CHANGELOG.md",
              },
            },
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "package.json"]);
      runGitIn(dir, ["commit", "-m", "Add: 初期機能を追加"]);
      runGitIn(dir, ["tag", "-a", "v1.0.0-alpha.1", "-m", "Release"]);

      writeFileSync(path.join(dir, "feature.txt"), "ok\n", "utf8");
      runGitIn(dir, ["add", "feature.txt"]);
      runGitIn(dir, ["commit", "-m", "Fix: アルファ版の不具合を修正"]);

      runRelease({
        command: "pre",
        cwd: dir,
        dryRun: false,
        skipCheck: true,
        noPush: true,
      });

      const pkg = JSON.parse(
        readFileSync(path.join(dir, "package.json"), "utf8"),
      ) as { version: string };
      expect(pkg.version).toBe("1.0.0-alpha.2");

      const changelog = readFileSync(
        path.join(dir, "README", "CHANGELOG.md"),
        "utf8",
      );
      expect(changelog).toContain("## [1.0.0-alpha.2] - ");
      expect(changelog).toContain("アルファ版の不具合を修正");
      expect(changelog).not.toContain("## [Unreleased]");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("major --pre --no-push で package.json・tauri.conf.json・Cargo.toml・Cargo.lock・CHANGELOG を 1.0.0-pre.1 へ一括同期する", () => {
    const dir = createTempRepo("toolkit-dev-release-major-pre-");
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify({ name: "app", version: "0.1.1-pre.3", toolkitDev: { release: { changelogFile: "README/CHANGELOG.md" } } }, null, 2)}\n`,
        "utf8",
      );
      mkdirSync(path.join(dir, "src-tauri"), { recursive: true });
      writeFileSync(
        path.join(dir, "src-tauri", "tauri.conf.json"),
        `${JSON.stringify({ productName: "app", version: "0.1.1-pre.3" }, null, 2)}\n`,
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src-tauri", "Cargo.toml"),
        `[package]\nname = "app"\nversion = "0.1.1-pre.3"\nedition = "2021"\n\n[dependencies]\n`,
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src-tauri", "Cargo.lock"),
        `version = 4\n\n[[package]]\nname = "app"\nversion = "0.1.1-pre.3"\n`,
        "utf8",
      );
      mkdirSync(path.join(dir, "src-tauri", "src"), { recursive: true });
      writeFileSync(
        path.join(dir, "src-tauri", "src", "main.rs"),
        "fn main() {}\n",
        "utf8",
      );
      runGitIn(dir, ["add", "-A"]);
      runGitIn(dir, ["commit", "-m", "Add: 初期機能を追加"]);
      runGitIn(dir, ["tag", "-a", "v0.1.1-pre.3", "-m", "Release"]);
      writeFileSync(path.join(dir, "feature.txt"), "ok\n", "utf8");
      runGitIn(dir, ["add", "feature.txt"]);
      runGitIn(dir, ["commit", "-m", "Change: 正式版に向けて画面を整理"]);

      runReleaseCli([
        "major",
        "--pre",
        "--no-push",
        "--skip-check",
        "--cwd",
        dir,
      ]);

      const read = (rel: string) => readFileSync(path.join(dir, rel), "utf8");
      expect(JSON.parse(read("package.json")).version).toBe("1.0.0-pre.1");
      expect(JSON.parse(read("src-tauri/tauri.conf.json")).version).toBe(
        "1.0.0-pre.1",
      );
      expect(read("src-tauri/Cargo.toml")).toContain(`version = "1.0.0-pre.1"`);
      expect(read("src-tauri/Cargo.lock")).toContain(`version = "1.0.0-pre.1"`);
      const changelog = read("README/CHANGELOG.md");
      expect(changelog).toContain("## [1.0.0-pre.1] - ");
      expect(changelog).toContain("正式版に向けて画面を整理");
      expect(runGitIn(dir, ["log", "-1", "--pretty=%s"])).toBe(
        "Dev: バージョンを v1.0.0-pre.1 へ更新",
      );
      expect(runGitIn(dir, ["status", "--porcelain"])).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("release 実行時に detached HEAD とリモートタグ重複を事前検知して孤立タグを残さない", () => {
    const remoteDir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-remote-"));
    const dir = createTempRepo("toolkit-dev-release-guard-");
    try {
      runGitIn(remoteDir, ["init", "--bare"]);

      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify({ name: "guard-pkg", version: "1.0.0" }, null, 2)}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "package.json"]);
      runGitIn(dir, ["commit", "-m", "Add: 初期リリース"]);
      runGitIn(dir, ["remote", "add", "origin", remoteDir]);
      runGitIn(dir, ["push", "origin", "prime"]);

      // 1. detached HEAD はエラー終了
      const headSha = runGitIn(dir, ["rev-parse", "HEAD"]);
      runGitIn(dir, ["checkout", "--detach", headSha]);
      expect(() =>
        runRelease({
          command: "release",
          cwd: dir,
          dryRun: false,
          skipCheck: true,
          noPush: true,
        }),
      ).toThrow(/detached HEAD/);

      // prime ブランチへ復帰
      runGitIn(dir, ["checkout", "prime"]);

      // 2. リモートに v1.0.0 が既にある場合、ローカルタグを作らずエラー終了
      runGitIn(dir, ["tag", "-a", "v1.0.0", "-m", "Remote tag"]);
      runGitIn(dir, ["push", "origin", "v1.0.0"]);
      runGitIn(dir, ["tag", "-d", "v1.0.0"]);

      expect(() =>
        runRelease({
          command: "release",
          cwd: dir,
          dryRun: false,
          skipCheck: true,
          noPush: false,
        }),
      ).toThrow(/リモート origin にタグ v1\.0\.0 は既に存在します/);

      // ローカルに孤立タグが残っていないことを確認
      expect(runGitIn(dir, ["tag", "-l", "v1.0.0"])).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(remoteDir, { recursive: true, force: true });
    }
  }, 60000);

  test("CLI でサブコマンド前にオプションを置いても受理し、未知フラグはエラーになる", () => {
    const dir = createTempRepo("toolkit-dev-release-cli-");
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify({ name: "cli-pkg", version: "1.0.0" }, null, 2)}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "package.json"]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);

      expect(() =>
        runReleaseCli(["--dry-run", "--skip-check", `--cwd=${dir}`, "pre"]),
      ).not.toThrow();

      expect(() => runReleaseCli(["pre", "--dryrun"])).toThrow(
        /未知のオプション/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("release: buildPostBumpSteps (--no-script 強制検証)", () => {
  test("scripts.fmt 定義時の誤再帰を防ぐため bun fmt に --no-script を付与する", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-postbump-"));
    try {
      // 1. check が無い場合: bun fmt --no-script のみ実行される
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "no-check-ci", version: "1.0.0" }, null, 2),
        "utf8",
      );
      const targets = detectVersionTargets(dir);
      const stepsWithoutCheckCi = buildPostBumpSteps(
        dir,
        targets,
        ["package.json", "README/CHANGELOG.md"],
        false,
      );

      expect(stepsWithoutCheckCi.map((s) => s.cmd)).toEqual([
        [
          "bun",
          "fmt",
          "--no-script",
          "--",
          "package.json",
          "README/CHANGELOG.md",
        ],
      ]);

      // 2. skipCheck: true の場合は bun fmt --no-script のみ実行される
      const stepsSkipCheck = buildPostBumpSteps(
        dir,
        targets,
        ["package.json"],
        true,
      );
      expect(stepsSkipCheck.map((s) => s.cmd)).toEqual([
        ["bun", "fmt", "--no-script", "--", "package.json"],
      ]);

      // 3. check がある場合は bun fmt --no-script 後に bun run check が生成される
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify(
          {
            name: "with-check-ci",
            version: "1.0.0",
            scripts: { fmt: "ank-fmt", check: "ank-check" },
          },
          null,
          2,
        ),
        "utf8",
      );
      const stepsWithCheckCi = buildPostBumpSteps(
        dir,
        targets,
        ["package.json"],
        false,
      );
      expect(stepsWithCheckCi.map((s) => s.cmd)).toEqual([
        ["bun", "fmt", "--no-script", "--", "package.json"],
        ["bun", "run", "check"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("release: スナップショットと途中失敗時ロールバック", () => {
  test("captureFileSnapshots / restoreFileSnapshots で既存ファイル復元と新規ファイル削除が行われる", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-snapshot-"));
    try {
      const existingFile = path.join(dir, "package.json");
      const originalRaw =
        '{\r\n  "name": "snap",\r\n  "version": "1.0.0"\r\n}\r\n';
      writeFileSync(existingFile, originalRaw, "utf8");

      const createdFile = path.join(dir, "README", "nested", "CHANGELOG.md");
      const snapshots = captureFileSnapshots([existingFile, createdFile]);

      writeFileSync(existingFile, '{"version":"9.9.9"}\n', "utf8");
      mkdirSync(path.dirname(createdFile), { recursive: true });
      writeFileSync(createdFile, "# 更新履歴\n", "utf8");

      restoreFileSnapshots(snapshots);

      expect(readFileSync(existingFile, "utf8")).toBe(originalRaw);
      expect(existsSync(createdFile)).toBe(false);
      expect(existsSync(path.join(dir, "README", "nested"))).toBe(false);
      expect(existsSync(path.join(dir, "README"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("事後検証失敗時にバージョンファイル群が復元され新規生成 CHANGELOG も削除される", () => {
    const dir = createTempRepo("toolkit-dev-rollback-new-");
    try {
      const originalPkg = `${JSON.stringify(
        {
          name: "rollback-app",
          version: "1.0.0",
          scripts: {
            check: "bun run ./fail-check.ts",
          },
          toolkitDev: {
            release: {
              preflight: [],
              changelogFile: "README/CHANGELOG.md",
            },
          },
        },
        null,
        2,
      )}\n`;
      const originalTauri = `${JSON.stringify({ productName: "RollbackApp", version: "1.0.0" }, null, 2)}\n`;
      const originalCargo =
        '[package]\nname = "rollback-app"\nversion = "1.0.0"\n';

      writeFileSync(path.join(dir, "package.json"), originalPkg, "utf8");
      writeFileSync(
        path.join(dir, "fail-check.ts"),
        'throw new Error("post-bump check failed");\n',
        "utf8",
      );
      mkdirSync(path.join(dir, "src-tauri"), { recursive: true });
      writeFileSync(
        path.join(dir, "src-tauri", "tauri.conf.json"),
        originalTauri,
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src-tauri", "Cargo.toml"),
        originalCargo,
        "utf8",
      );

      runGitIn(dir, ["add", "."]);
      runGitIn(dir, ["commit", "-m", "Add: 初期構成を追加"]);

      expect(() =>
        runRelease({
          command: "patch",
          cwd: dir,
          dryRun: false,
          skipCheck: false,
          noPush: true,
        }),
      ).toThrow(/コマンド実行に失敗しました/);

      expect(readFileSync(path.join(dir, "package.json"), "utf8")).toBe(
        originalPkg,
      );
      expect(
        readFileSync(path.join(dir, "src-tauri", "tauri.conf.json"), "utf8"),
      ).toBe(originalTauri);
      expect(
        readFileSync(path.join(dir, "src-tauri", "Cargo.toml"), "utf8"),
      ).toBe(originalCargo);
      expect(existsSync(path.join(dir, "README", "CHANGELOG.md"))).toBe(false);
      expect(existsSync(path.join(dir, "README"))).toBe(false);
      expect(runGitIn(dir, ["status", "--porcelain"])).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("既存 CHANGELOG 更新後の事後検証失敗時も package.json と CHANGELOG が元内容へ復元される", () => {
    const dir = createTempRepo("toolkit-dev-rollback-existing-");
    try {
      const originalPkg = `${JSON.stringify(
        {
          name: "rollback-existing",
          version: "1.0.0",
          scripts: {
            check: "bun run ./fail-check.ts",
          },
          toolkitDev: {
            release: {
              preflight: [],
              changelogFile: "README/CHANGELOG.md",
            },
          },
        },
        null,
        2,
      )}\n`;
      const originalChangelog = "# 更新履歴\n\n## [1.0.0] - 2026-01-01\n";

      writeFileSync(path.join(dir, "package.json"), originalPkg, "utf8");
      writeFileSync(
        path.join(dir, "fail-check.ts"),
        'throw new Error("post-bump check failed");\n',
        "utf8",
      );
      mkdirSync(path.join(dir, "README"), { recursive: true });
      writeFileSync(
        path.join(dir, "README", "CHANGELOG.md"),
        originalChangelog,
        "utf8",
      );

      runGitIn(dir, ["add", "."]);
      runGitIn(dir, ["commit", "-m", "Add: 既存履歴付き構成を追加"]);

      expect(() =>
        runRelease({
          command: "minor",
          cwd: dir,
          dryRun: false,
          skipCheck: false,
          noPush: true,
        }),
      ).toThrow(/コマンド実行に失敗しました/);

      expect(readFileSync(path.join(dir, "package.json"), "utf8")).toBe(
        originalPkg,
      );
      expect(
        readFileSync(path.join(dir, "README", "CHANGELOG.md"), "utf8"),
      ).toBe(originalChangelog);
      expect(runGitIn(dir, ["status", "--porcelain"])).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("複数ファイル書き換え途中でエラーになった場合も先行変更ファイルが元状態へ復元される", () => {
    const dir = createTempRepo("toolkit-dev-rollback-partial-");
    try {
      const originalPkg = `${JSON.stringify({ name: "partial-pkg", version: "1.0.0" }, null, 2)}\n`;
      const brokenTauri = `${JSON.stringify({ productName: "Broken" }, null, 2)}\n`;

      writeFileSync(path.join(dir, "package.json"), originalPkg, "utf8");
      mkdirSync(path.join(dir, "src-tauri"), { recursive: true });
      writeFileSync(
        path.join(dir, "src-tauri", "tauri.conf.json"),
        brokenTauri,
        "utf8",
      );

      runGitIn(dir, ["add", "."]);
      runGitIn(dir, ["commit", "-m", "Add: 途中失敗検証用ファイル"]);

      expect(() =>
        runRelease({
          command: "patch",
          cwd: dir,
          dryRun: false,
          skipCheck: true,
          noPush: true,
        }),
      ).toThrow(/トップレベル "version" フィールドが見つかりません/);

      expect(readFileSync(path.join(dir, "package.json"), "utf8")).toBe(
        originalPkg,
      );
      expect(
        readFileSync(path.join(dir, "src-tauri", "tauri.conf.json"), "utf8"),
      ).toBe(brokenTauri);
      expect(runGitIn(dir, ["status", "--porcelain"])).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("release: セキュリティ境界・dry-run 非変更・Cargo 拡張テスト", () => {
  test("resolveSafeOutputPath は上位脱出・.git 配下・先頭ハイフン・絶対パスを拒否する", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-safepath-"));
    try {
      const ok = resolveSafeOutputPath(dir, "README/CHANGELOG.md");
      expect(ok.relPath).toBe("README/CHANGELOG.md");
      expect(ok.absPath).toBe(path.resolve(dir, "README", "CHANGELOG.md"));

      expect(() => resolveSafeOutputPath(dir, "../escape.md")).toThrow();
      expect(() => resolveSafeOutputPath(dir, ".git/config")).toThrow();
      expect(() => resolveSafeOutputPath(dir, ".GIT/config")).toThrow();
      expect(() => resolveSafeOutputPath(dir, "-weird.md")).toThrow();
      expect(() =>
        resolveSafeOutputPath(dir, path.resolve(dir, "README.md")),
      ).toThrow();
      expect(() => runReleaseCli(["--", "--help"])).toThrow(/未対応のコマンド/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("runRelease は changelogFile にパストラバーサルが指定された場合エラーを投げる", () => {
    const dir = createTempRepo("toolkit-dev-release-traversal-");
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify(
          {
            name: "traversal-pkg",
            version: "1.0.0",
            toolkitDev: {
              release: {
                changelogFile: "../outside-changelog.md",
              },
            },
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "package.json"]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);

      expect(() =>
        runRelease({
          command: "pre",
          cwd: dir,
          dryRun: true,
          skipCheck: true,
          noPush: true,
        }),
      ).toThrow(/リポジトリ外|保護領域|安全な相対パス/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--dry-run 時は preflight コマンド（ファイル書き換えを伴う check 等）を実行せずツリーを変更しない", () => {
    const dir = createTempRepo("toolkit-dev-release-dryrun-");
    try {
      const markerPath = path.join(dir, "preflight-ran.txt");
      writeFileSync(
        path.join(dir, "touch-marker.ts"),
        'import { writeFileSync } from "node:fs"; writeFileSync("preflight-ran.txt", "ran");\n',
        "utf8",
      );
      const originalPkg = `${JSON.stringify(
        {
          name: "dryrun-pkg",
          version: "1.0.0",
          toolkitDev: {
            release: {
              preflight: [["bun", "run", "./touch-marker.ts"]],
            },
          },
        },
        null,
        2,
      )}\n`;
      writeFileSync(path.join(dir, "package.json"), originalPkg, "utf8");
      runGitIn(dir, ["add", "."]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);

      runRelease({
        command: "patch",
        cwd: dir,
        dryRun: true,
        skipCheck: false,
        noPush: true,
      });

      expect(existsSync(markerPath)).toBe(false);
      expect(readFileSync(path.join(dir, "package.json"), "utf8")).toBe(
        originalPkg,
      );
      expect(runGitIn(dir, ["status", "--porcelain"])).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("バンプコマンドも detached HEAD 状態では実行を拒否する", () => {
    const dir = createTempRepo("toolkit-dev-release-detached-bump-");
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify({ name: "detached-pkg", version: "1.0.0" }, null, 2)}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "package.json"]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);
      const head = runGitIn(dir, ["rev-parse", "HEAD"]);
      runGitIn(dir, ["checkout", "--detach", head]);

      expect(() =>
        runRelease({
          command: "pre",
          cwd: dir,
          dryRun: false,
          skipCheck: true,
          noPush: true,
        }),
      ).toThrow(/detached HEAD/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Cargo.toml 複数行文字列内の擬似 [package] / [dependencies] に誤反応せず、Cargo Workspace ルートの Cargo.lock へフォールバックする", () => {
    const cargoWithMultiline = `[metadata]
note = """
[package]
version = "9.9.9"
"""

[package] # 実際のパッケージ定義
name = "real-crate"
description = """
[dependencies]
version = "8.8.8"
"""
version = "1.2.3"
`;
    expect(readCargoPackageField(cargoWithMultiline, "version")).toBe("1.2.3");
    const updated = replaceCargoTomlVersion(cargoWithMultiline, "1.2.4");
    expect(updated).toContain('version = "9.9.9"');
    expect(updated).toContain('version = "8.8.8"');
    expect(updated).toContain('version = "1.2.4"');

    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-workspace-lock-"));
    try {
      const subCargoDir = path.join(dir, "src-tauri");
      mkdirSync(subCargoDir, { recursive: true });
      const rootLock = path.join(dir, "Cargo.lock");
      writeFileSync(rootLock, "# workspace lock\n", "utf8");
      expect(resolveCargoLockPath(dir, subCargoDir)).toBe(rootLock);

      const directLock = path.join(subCargoDir, "Cargo.lock");
      writeFileSync(directLock, "# direct lock\n", "utf8");
      expect(resolveCargoLockPath(dir, subCargoDir)).toBe(directLock);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("release: Fail-Closed 作業ツリー汚染ガード・--tag・原子的 push", () => {
  test("parsePorcelainStatusZ は R/C の移動元トークン・先頭空白付き行・未追跡ファイルを正確にパースする", () => {
    const raw =
      " M src/app.ts\0" +
      "R  src/new-name.ts\0src/old-name.ts\0" +
      "C  docs/copy.md\0docs/orig.md\0" +
      "?? temp/untracked.txt\0";
    expect(parsePorcelainStatusZ(raw)).toEqual([
      "docs/copy.md",
      "docs/orig.md",
      "src/app.ts",
      "src/new-name.ts",
      "src/old-name.ts",
      "temp/untracked.txt",
    ]);
  });

  test("preflight 実行で未コミット変更が残った場合は Fail-Closed で停止し、対象外ファイルを勝手に削除しない", () => {
    const dir = createTempRepo("toolkit-dev-preflight-dirty-");
    try {
      const strayPath = path.join(dir, "generated", "stray.txt");
      writeFileSync(
        path.join(dir, "dirty-preflight.ts"),
        [
          'import { mkdirSync, writeFileSync } from "node:fs";',
          'mkdirSync("generated", { recursive: true });',
          'writeFileSync("generated/stray.txt", "dirty\\n", "utf8");',
        ].join("\n"),
        "utf8",
      );
      const originalPkg = `${JSON.stringify(
        {
          name: "preflight-dirty-pkg",
          version: "1.0.0",
          toolkitDev: {
            release: {
              preflight: [["bun", "run", "./dirty-preflight.ts"]],
            },
          },
        },
        null,
        2,
      )}\n`;
      writeFileSync(path.join(dir, "package.json"), originalPkg, "utf8");
      runGitIn(dir, ["add", "."]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);

      expect(() =>
        runRelease({
          command: "patch",
          cwd: dir,
          dryRun: false,
          skipCheck: false,
          noPush: true,
        }),
      ).toThrow(/generated\/stray\.txt/);

      expect(existsSync(strayPath)).toBe(true);
      expect(readFileSync(path.join(dir, "package.json"), "utf8")).toBe(
        originalPkg,
      );
      expect(listDirtyWorkingTreePaths(dir)).toEqual(["generated/stray.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("post-bump 検証で filesToStage 外ファイルが変更された場合はエラー停止し、package.json をロールバックしつつ対象外ファイルは保持する", () => {
    const dir = createTempRepo("toolkit-dev-postbump-dirty-");
    try {
      const strayPath = path.join(dir, "extra.txt");
      writeFileSync(
        path.join(dir, "dirty-check.ts"),
        'import { writeFileSync } from "node:fs"; writeFileSync("extra.txt", "side-effect\\n", "utf8");\n',
        "utf8",
      );
      const originalPkg = `${JSON.stringify(
        {
          name: "postbump-dirty-pkg",
          version: "1.0.0",
          scripts: {
            check: "bun run ./dirty-check.ts",
          },
          toolkitDev: {
            release: {
              preflight: [],
            },
          },
        },
        null,
        2,
      )}\n`;
      writeFileSync(path.join(dir, "package.json"), originalPkg, "utf8");
      runGitIn(dir, ["add", "."]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);

      expect(() =>
        runRelease({
          command: "patch",
          cwd: dir,
          dryRun: false,
          skipCheck: false,
          noPush: true,
        }),
      ).toThrow(/extra\.txt/);

      // package.json は元の内容へロールバックされ、対象外ファイルは勝手に消されない
      expect(readFileSync(path.join(dir, "package.json"), "utf8")).toBe(
        originalPkg,
      );
      expect(existsSync(strayPath)).toBe(true);
      expect(listDirtyWorkingTreePaths(dir)).toEqual(["extra.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pre --tag --no-push はローカルにコミットと注釈付きタグを作成し、既存タグ重複や release --tag 併用は事前エラー拒否する", () => {
    const dir = createTempRepo("toolkit-dev-pre-tag-local-");
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify({ name: "tag-local-pkg", version: "1.0.0" }, null, 2)}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "package.json"]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);

      expect(() =>
        runReleaseCli(["release", "--tag", "--dry-run", "--cwd", dir]),
      ).toThrow(/--tag は major \/ minor \/ patch \/ pre/);

      runReleaseCli([
        "pre",
        "--tag",
        "--no-push",
        "--skip-check",
        "--cwd",
        dir,
      ]);
      expect(runGitIn(dir, ["tag", "-l", "v1.0.1-pre.1"])).toBe("v1.0.1-pre.1");
      expect(runGitIn(dir, ["log", "-1", "--pretty=%s"])).toBe(
        "Dev: バージョンを v1.0.1-pre.1 へ更新",
      );
      expect(runGitIn(dir, ["status", "--porcelain"])).toBe("");

      // 次のバージョン予定タグ v1.0.1-pre.2 を先に作っておくと事前エラーで停止する
      runGitIn(dir, ["tag", "-a", "v1.0.1-pre.2", "-m", "Pre-existing"]);
      const beforePkg = readFileSync(path.join(dir, "package.json"), "utf8");
      const beforeHead = runGitIn(dir, ["rev-parse", "HEAD"]);
      expect(() =>
        runRelease({
          command: "pre",
          cwd: dir,
          tag: true,
          dryRun: false,
          skipCheck: true,
          noPush: true,
        }),
      ).toThrow(/タグ v1\.0\.1-pre\.2 は既に存在します/);

      expect(readFileSync(path.join(dir, "package.json"), "utf8")).toBe(
        beforePkg,
      );
      expect(runGitIn(dir, ["rev-parse", "HEAD"])).toBe(beforeHead);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("pre --tag と release が bare remote へコミットと注釈付きタグを --atomic で push する", () => {
    const remoteDir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-atomic-r-"));
    const dir = createTempRepo("toolkit-dev-atomic-");
    try {
      runGitIn(remoteDir, ["init", "--bare"]);

      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify({ name: "atomic-pkg", version: "1.0.0" }, null, 2)}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "package.json"]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);
      runGitIn(dir, ["remote", "add", "origin", remoteDir]);
      runGitIn(dir, ["push", "-u", "origin", "prime"]);

      // 1. pre --tag でコミットとタグを同時 push
      runReleaseCli(["pre", "--tag", "--skip-check", "--cwd", dir]);
      const localHeadAfterPre = runGitIn(dir, ["rev-parse", "HEAD"]);
      expect(runGitIn(remoteDir, ["rev-parse", "refs/heads/prime"])).toBe(
        localHeadAfterPre,
      );
      expect(runGitIn(remoteDir, ["tag", "-l", "v1.0.1-pre.1"])).toBe(
        "v1.0.1-pre.1",
      );

      // 2. リモートに次タグが既にある場合、pre --tag はバンプ前に停止
      runGitIn(dir, ["tag", "-a", "v1.0.1-pre.2", "-m", "Remote pre-tag"]);
      runGitIn(dir, ["push", "origin", "v1.0.1-pre.2"]);
      runGitIn(dir, ["tag", "-d", "v1.0.1-pre.2"]);
      expect(() =>
        runRelease({
          command: "pre",
          cwd: dir,
          tag: true,
          dryRun: false,
          skipCheck: true,
          noPush: false,
        }),
      ).toThrow(/リモート origin にタグ v1\.0\.1-pre\.2 は既に存在します/);
      expect(runGitIn(dir, ["rev-parse", "HEAD"])).toBe(localHeadAfterPre);

      // 3. 通常の patch（タグ無し）→ release サブコマンドで --atomic push
      runRelease({
        command: "patch",
        cwd: dir,
        dryRun: false,
        skipCheck: true,
        noPush: true,
      });
      const localHeadAfterPatch = runGitIn(dir, ["rev-parse", "HEAD"]);
      runRelease({
        command: "release",
        cwd: dir,
        dryRun: false,
        skipCheck: true,
        noPush: false,
      });
      expect(runGitIn(remoteDir, ["rev-parse", "refs/heads/prime"])).toBe(
        localHeadAfterPatch,
      );
      expect(runGitIn(remoteDir, ["tag", "-l", "v1.0.1"])).toBe("v1.0.1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(remoteDir, { recursive: true, force: true });
    }
  }, 60000);

  test("formatBumpCompletionMessages が tagged / noPush / prime 分岐に応じた正確な案内を返す", () => {
    const noTagDevelop = formatBumpCompletionMessages({
      nextVersion: "1.0.1-pre.1",
      branch: "develop",
      tagged: false,
      noPush: true,
    }).join("\n");
    expect(noTagDevelop).toContain("ci-release");
    expect(noTagDevelop).toContain("不要");

    const taggedPrimePushed = formatBumpCompletionMessages({
      nextVersion: "1.0.1",
      branch: "prime",
      tagged: true,
      noPush: false,
    }).join("\n");
    expect(taggedPrimePushed).toContain("原子的");
    expect(taggedPrimePushed).toContain("v1.0.1");

    const taggedDevelopNoPush = formatBumpCompletionMessages({
      nextVersion: "1.0.1-pre.2",
      branch: "develop",
      tagged: true,
      noPush: true,
    }).join("\n");
    expect(taggedDevelopNoPush).toContain(
      "git push --atomic origin HEAD v1.0.1-pre.2",
    );
    expect(taggedDevelopNoPush).toContain("ci-release");

    const ltsPushed = formatBumpCompletionMessages({
      nextVersion: "1.2.4",
      branch: "lts/v1",
      tagged: false,
      noPush: false,
    }).join("\n");
    expect(ltsPushed).toContain("LTS ブランチ lts/v1");
    expect(ltsPushed).toContain("Latest");
  });
});

describe("release: リリース実行ブランチ制限（prime / lts/v<MAJOR>）", () => {
  test("parseLtsBranchMajor / isAllowedReleaseBranch / assertAllowedReleaseBranch がブランチ種別と LTS メジャー整合を検証する", () => {
    expect(parseLtsBranchMajor("lts/v1")).toBe(1);
    expect(parseLtsBranchMajor("lts/v12")).toBe(12);
    expect(parseLtsBranchMajor("lts/v0")).toBe(0);
    expect(parseLtsBranchMajor("lts/v01")).toBeNull();
    expect(parseLtsBranchMajor("lts/v1-hotfix")).toBeNull();
    expect(parseLtsBranchMajor("prime")).toBeNull();

    expect(isAllowedReleaseBranch("prime")).toBe(true);
    expect(isAllowedReleaseBranch("lts/v1")).toBe(true);
    expect(isAllowedReleaseBranch("develop")).toBe(false);
    expect(isAllowedReleaseBranch("main")).toBe(false);
    expect(isAllowedReleaseBranch("feature/release")).toBe(false);
    expect(isAllowedReleaseBranch("main", ["main"])).toBe(true);
    expect(isAllowedReleaseBranch("lts/v1", ["main"])).toBe(false);

    expect(
      assertAllowedReleaseBranch({
        branch: "prime",
        versions: ["2.0.0-pre.1"],
      }),
    ).toEqual({ branch: "prime", isLts: false, ltsMajor: null });
    expect(
      assertAllowedReleaseBranch({
        branch: "lts/v1",
        versions: ["1.2.3", "1.2.4"],
      }),
    ).toEqual({ branch: "lts/v1", isLts: true, ltsMajor: 1 });

    expect(() =>
      assertAllowedReleaseBranch({ branch: "develop", versions: ["1.0.1"] }),
    ).toThrow(/ブランチ "develop" ではリリース処理を実行できません/);
    expect(() =>
      assertAllowedReleaseBranch({
        branch: "lts/v1",
        versions: ["1.2.3", "2.0.0"],
      }),
    ).toThrow(/LTS ブランチ "lts\/v1" ではメジャーバージョン 1\.x\.x のみ/);
  });

  test("develop ブランチでは dry-run を含め事前検証より前に即エラーで拒否する", () => {
    const dir = createTempRepo("toolkit-dev-release-develop-deny-", "develop");
    try {
      const markerPath = path.join(dir, "preflight-should-not-run.txt");
      writeFileSync(
        path.join(dir, "mark.ts"),
        'import { writeFileSync } from "node:fs"; writeFileSync("preflight-should-not-run.txt", "ran");\n',
        "utf8",
      );
      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify(
          {
            name: "deny-develop-pkg",
            version: "1.0.0",
            toolkitDev: {
              release: {
                preflight: [["bun", "run", "./mark.ts"]],
              },
            },
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "."]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);

      expect(() =>
        runRelease({
          command: "pre",
          cwd: dir,
          dryRun: true,
          skipCheck: false,
          noPush: true,
        }),
      ).toThrow(/ブランチ "develop" ではリリース処理を実行できません/);
      expect(() =>
        runRelease({
          command: "patch",
          cwd: dir,
          dryRun: false,
          skipCheck: false,
          noPush: true,
        }),
      ).toThrow(/ブランチ "develop" ではリリース処理を実行できません/);
      expect(existsSync(markerPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("lts/v1 ブランチでは 1.x.x の更新のみ許可し、major 繰り上げ（2.0.0）は拒否する", () => {
    const dir = createTempRepo("toolkit-dev-release-lts-v1-", "lts/v1");
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify({ name: "lts-app", version: "1.2.3" }, null, 2)}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "package.json"]);
      runGitIn(dir, ["commit", "-m", "Add: v1 初期状態"]);

      expect(() =>
        runRelease({
          command: "major",
          cwd: dir,
          dryRun: false,
          skipCheck: true,
          noPush: true,
        }),
      ).toThrow(/LTS ブランチ "lts\/v1" ではメジャーバージョン 1\.x\.x のみ/);

      runRelease({
        command: "patch",
        cwd: dir,
        dryRun: false,
        skipCheck: true,
        noPush: true,
      });
      const pkg = JSON.parse(
        readFileSync(path.join(dir, "package.json"), "utf8"),
      ) as { version: string };
      expect(pkg.version).toBe("1.2.4");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("toolkitDev.release.allowedBranches で許可ブランチをカスタマイズできる", () => {
    const dir = createTempRepo("toolkit-dev-release-custom-branch-", "main");
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        `${JSON.stringify(
          {
            name: "custom-branch-pkg",
            version: "1.0.0",
            toolkitDev: {
              release: {
                allowedBranches: ["main"],
              },
            },
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      runGitIn(dir, ["add", "package.json"]);
      runGitIn(dir, ["commit", "-m", "Add: init"]);

      expect(() =>
        runRelease({
          command: "patch",
          cwd: dir,
          dryRun: true,
          skipCheck: true,
          noPush: true,
        }),
      ).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
