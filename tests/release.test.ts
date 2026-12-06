import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assertConsistentVersions,
  buildPreflightSteps,
  computeNextVersion,
  detectVersionTargets,
  parseSemver,
  readCargoPackageField,
  replaceCargoTomlVersion,
  replaceJsonTopLevelVersion,
  runRelease,
  runReleaseCli,
} from "../tools/release.ts";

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

function createTempRepo(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  runGitIn(dir, ["init", "-b", "main"]);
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
          scripts: { "check:ci": "bun check", test: "bun test" },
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
        "bun run check:ci",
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
  });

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
      runGitIn(dir, ["push", "origin", "main"]);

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

      // main ブランチへ復帰
      runGitIn(dir, ["checkout", "main"]);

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
  });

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
