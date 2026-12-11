import { afterEach, describe, expect, test } from "bun:test";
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
  findInternalCargoDeps,
  findInternalPackageJsonDeps,
  parseInternalPackageSpec,
  replacePackageJsonSpec,
  retargetCargoDeps,
  retargetWorkflowRefs,
  runUpdate,
  runUpdateCli,
} from "../tools/update.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("update: package.json 自社依存の検出と置換", () => {
  test("github: / git+https: の自社依存のみ検出し、他オーナー・npm・link: 等は対象外にする", () => {
    const pkg = JSON.stringify(
      {
        dependencies: {
          "@ankred/a": "github:Ank-red/a#v1.0.0-pre.1",
          "@ankred/b": "git+https://github.com/Ank-red/b.git#v0.1.0",
          "@ankred/c": "github:ank-red/c",
          "@ankred/d": "github:Ank-red/d#prime",
          other: "github:someone/other#v1.0.0",
          npmdep: "^1.0.0",
          local: "link:../local",
        },
        devDependencies: {
          "@ankred/a": "github:Ank-red/a#v1.0.0-pre.1",
        },
      },
      null,
      2,
    );

    const deps = findInternalPackageJsonDeps(pkg);
    expect(
      deps.map((d) => `${d.section}:${d.name}:${d.repo}:${d.currentRef}`),
    ).toEqual([
      "dependencies:@ankred/a:Ank-red/a:v1.0.0-pre.1",
      "dependencies:@ankred/b:Ank-red/b:v0.1.0",
      "dependencies:@ankred/c:ank-red/c:null",
      "dependencies:@ankred/d:Ank-red/d:prime",
      "devDependencies:@ankred/a:Ank-red/a:v1.0.0-pre.1",
    ]);
  });

  test("parseInternalPackageSpec はコミット・ブランチ参照も抽出する", () => {
    expect(parseInternalPackageSpec("github:Ank-red/x#a4e56d9")).toEqual({
      repo: "Ank-red/x",
      ref: "a4e56d9",
    });
    expect(parseInternalPackageSpec("github:other/x#prime")).toBeNull();
  });

  test("インデント・改行を維持したまま対象の依存指定のみを置換する", () => {
    const original =
      '{\r\n    "dependencies": {\r\n        "@ankred/a": "github:Ank-red/a#v1.0.0-pre.1",\r\n        "x": "^1.0.0"\r\n    }\r\n}\r\n';
    const next = replacePackageJsonSpec(
      original,
      "github:Ank-red/a#v1.0.0-pre.1",
      "github:Ank-red/a#prime",
    );
    expect(next).toBe(original.replace("#v1.0.0-pre.1", "#prime"));
    expect(() =>
      replacePackageJsonSpec(original, "github:Ank-red/none#v1", "x"),
    ).toThrow();
  });
});

describe("update: Cargo.toml 自社依存の検出と prime 追従化", () => {
  const cargo = `[package]
name = "sample"
version = "0.1.0"

[dependencies]
# toolkit-vr = { git = "https://github.com/Ank-red/toolkit-vr.git", tag = "v0.0.1" }
toolkit-vr = { git = "https://github.com/Ank-red/toolkit-vr.git", tag = "v1.0.0-pre.6" } # VR
serde = { version = "1", features = ["derive"] }
third = { git = "https://github.com/someone/third.git", tag = "v1.0.0" }
pinned = { git = "https://github.com/Ank-red/pinned", rev = "abc123" }
bare = { git = "https://github.com/Ank-red/bare.git" }
multi = {
  git = "https://github.com/Ank-red/multi.git",
  tag = "v1.0.0",
}

[dependencies.sub]
git = "https://github.com/Ank-red/sub.git"
tag = "v2.0.0"

[dependencies.subbare]
git = 'https://github.com/Ank-red/subbare.git'

[dev-dependencies]
toolkit-vr = { git = "https://github.com/Ank-red/toolkit-vr.git", branch = "prime" }
`;

  test("自社 Git 依存のみを参照種別付きで検出し、コメント行と他オーナーを除外する", () => {
    expect(
      findInternalCargoDeps(cargo).map(
        (d) => `${d.name}:${d.refKind}:${d.currentRef}`,
      ),
    ).toEqual([
      "toolkit-vr:tag:v1.0.0-pre.6",
      "pinned:rev:abc123",
      "bare:null:null",
      "multi:tag:v1.0.0",
      "sub:tag:v2.0.0",
      "subbare:null:null",
      "toolkit-vr:branch:prime",
    ]);
  });

  test("tag / rev を branch = prime へ置換し、参照なしには追加し、コメント・他依存は維持する", () => {
    const next = retargetCargoDeps(cargo);
    expect(next).toContain(
      '# toolkit-vr = { git = "https://github.com/Ank-red/toolkit-vr.git", tag = "v0.0.1" }',
    );
    expect(next).toContain(
      'toolkit-vr = { git = "https://github.com/Ank-red/toolkit-vr.git", branch = "prime" } # VR',
    );
    expect(next).toContain(
      'third = { git = "https://github.com/someone/third.git", tag = "v1.0.0" }',
    );
    expect(next).toContain(
      'pinned = { git = "https://github.com/Ank-red/pinned", branch = "prime" }',
    );
    expect(next).toContain(
      'bare = { git = "https://github.com/Ank-red/bare.git", branch = "prime" }',
    );
    expect(next).toContain(
      'multi = {\n  git = "https://github.com/Ank-red/multi.git",\n  branch = "prime",\n}',
    );
    expect(next).toContain(
      '[dependencies.sub]\ngit = "https://github.com/Ank-red/sub.git"\nbranch = "prime"\n',
    );
    expect(next).toContain(
      "[dependencies.subbare]\ngit = 'https://github.com/Ank-red/subbare.git'\nbranch = 'prime'\n",
    );
    expect(
      findInternalCargoDeps(next).every(
        (d) => d.refKind === "branch" && d.currentRef === "prime",
      ),
    ).toBe(true);
    // 冪等
    expect(retargetCargoDeps(next)).toBe(next);
  });

  test("CRLF を維持する", () => {
    const crlf =
      '[dependencies]\r\ncore = { git = "https://github.com/Ank-red/core.git", tag = "v0.1.0" }\r\n';
    expect(retargetCargoDeps(crlf)).toBe(
      '[dependencies]\r\ncore = { git = "https://github.com/Ank-red/core.git", branch = "prime" }\r\n',
    );
  });
});

describe("update: ワークフロー参照の prime 統一", () => {
  test("github:Ank-red/<repo>#<ref> を #prime へ置換し、他オーナーと prime は維持する", () => {
    const wf = [
      "run: bunx -p github:Ank-red/toolkit-dev#v1.0.0-pre.7 ank-release-notes --tag x",
      'TOOLKIT_DEV_SPEC: "github:Ank-red/toolkit-dev#prime"',
      "run: bunx -p github:other/tool#v1.0.0 tool",
    ].join("\n");
    const res = retargetWorkflowRefs(wf);
    expect(res.changes).toEqual([
      { repo: "Ank-red/toolkit-dev", from: "v1.0.0-pre.7" },
    ]);
    expect(res.content).toBe(
      wf.replace("toolkit-dev#v1.0.0-pre.7", "toolkit-dev#prime"),
    );
  });
});

describe("update: runUpdate", () => {
  function setupRepo(): string {
    const dir = makeTempDir("toolkit-dev-update-");
    writeFileSync(
      path.join(dir, "package.json"),
      '{\n  "name": "x",\n  "devDependencies": {\n    "@ankred/toolkit-dev": "github:Ank-red/toolkit-dev#v1.0.0-pre.8",\n    "vite": "^7.0.0"\n  }\n}\n',
      "utf8",
    );
    writeFileSync(path.join(dir, "bun.lock"), "LOCK-BEFORE", "utf8");
    mkdirSync(path.join(dir, "src-tauri"), { recursive: true });
    writeFileSync(
      path.join(dir, "src-tauri", "Cargo.toml"),
      '[dependencies]\ntoolkit-vr = { git = "https://github.com/Ank-red/toolkit-vr.git", tag = "v1.0.0-pre.6" }\n',
      "utf8",
    );
    writeFileSync(
      path.join(dir, "src-tauri", "Cargo.lock"),
      "CARGO-LOCK-BEFORE",
      "utf8",
    );
    mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
    writeFileSync(
      path.join(dir, ".github", "workflows", "release.yml"),
      "run: bunx -p github:Ank-red/toolkit-dev#v1.0.0-pre.7 ank-release-notes\n",
      "utf8",
    );
    return dir;
  }

  test("--dry-run はファイルを書き換えず、変更予定とコマンドのみ返す", () => {
    const dir = setupRepo();
    const before = readFileSync(path.join(dir, "package.json"), "utf8");
    const executed: string[][] = [];
    const res = runUpdate({
      cwd: dir,
      dryRun: true,
      runCommand: (cmd) => executed.push(cmd),
    });

    expect(executed).toEqual([]);
    expect(readFileSync(path.join(dir, "package.json"), "utf8")).toBe(before);
    expect(res.changedFiles.sort()).toEqual([
      ".github/workflows/release.yml",
      "package.json",
      "src-tauri/Cargo.toml",
    ]);
    expect(res.commands).toEqual([
      ["bun", "update"],
      ["cargo", "update", "--manifest-path", "src-tauri/Cargo.toml"],
    ]);
  });

  test("package.json・Cargo.toml・ワークフローを prime 追従へ統一し、--internal-only では自社依存のみ更新する", () => {
    const dir = setupRepo();
    const executed: string[][] = [];
    const res = runUpdate({
      cwd: dir,
      internalOnly: true,
      runCommand: (cmd) => executed.push(cmd),
    });

    expect(
      res.items.map((i) => `${i.source}:${i.name}:${i.from}:${i.status}`),
    ).toEqual([
      "package.json:@ankred/toolkit-dev:v1.0.0-pre.8:retargeted",
      "Cargo.toml:toolkit-vr:tag=v1.0.0-pre.6:retargeted",
      "workflow:Ank-red/toolkit-dev:v1.0.0-pre.7:retargeted",
    ]);
    expect(executed).toEqual([
      ["bun", "update", "@ankred/toolkit-dev"],
      [
        "cargo",
        "update",
        "--manifest-path",
        "src-tauri/Cargo.toml",
        "-p",
        "toolkit-vr",
      ],
    ]);
    expect(readFileSync(path.join(dir, "package.json"), "utf8")).toContain(
      '"@ankred/toolkit-dev": "github:Ank-red/toolkit-dev#prime"',
    );
    expect(
      readFileSync(path.join(dir, "src-tauri", "Cargo.toml"), "utf8"),
    ).toContain('branch = "prime"');
    expect(
      readFileSync(
        path.join(dir, ".github", "workflows", "release.yml"),
        "utf8",
      ),
    ).toContain("github:Ank-red/toolkit-dev#prime");

    // 2 回目は追従済みとして何も書き換えない
    const second = runUpdate({
      cwd: dir,
      internalOnly: true,
      runCommand: () => {},
    });
    expect(second.changedFiles).toEqual([]);
    expect(second.items.every((i) => i.status === "tracking")).toBe(true);
  });

  test("コマンド失敗時はマニフェスト・ワークフロー・ロックファイルを実行前の内容へ戻してエラーを再送出する", () => {
    const dir = setupRepo();
    const files = [
      "package.json",
      "bun.lock",
      path.join("src-tauri", "Cargo.toml"),
      path.join("src-tauri", "Cargo.lock"),
      path.join(".github", "workflows", "release.yml"),
    ];
    const before = new Map(
      files.map((f) => [f, readFileSync(path.join(dir, f), "utf8")]),
    );

    let rewrittenBeforeFail = false;
    expect(() =>
      runUpdate({
        cwd: dir,
        runCommand: (cmd) => {
          if (cmd[0] === "bun") {
            // bun update がロックファイルを書き換えた後に cargo が失敗する状況を再現
            writeFileSync(path.join(dir, "bun.lock"), "LOCK-AFTER", "utf8");
            return;
          }
          rewrittenBeforeFail =
            readFileSync(path.join(dir, "package.json"), "utf8").includes(
              "#prime",
            ) &&
            readFileSync(
              path.join(dir, ".github", "workflows", "release.yml"),
              "utf8",
            ).includes("#prime");
          throw new Error("cargo update failed");
        },
      }),
    ).toThrow(/cargo update failed/);

    expect(rewrittenBeforeFail).toBe(true);
    for (const [f, content] of before) {
      expect(readFileSync(path.join(dir, f), "utf8")).toBe(content);
    }
  });

  test("自社依存が無い場合は外部依存の更新コマンドのみ実行する", () => {
    const dir = makeTempDir("toolkit-dev-update-none-");
    writeFileSync(
      path.join(dir, "package.json"),
      '{ "dependencies": { "x": "^1.0.0" } }\n',
      "utf8",
    );
    const executed: string[][] = [];
    const res = runUpdate({
      cwd: dir,
      runCommand: (cmd) => executed.push(cmd),
    });
    expect(res.items).toEqual([]);
    expect(executed).toEqual([["bun", "update"]]);

    const internal = runUpdate({
      cwd: dir,
      internalOnly: true,
      runCommand: (cmd) => executed.push(cmd),
    });
    expect(internal.commands).toEqual([]);
  });

  test("廃止した --pre / --major は未知フラグとして拒否する", () => {
    expect(() => runUpdateCli(["--pre"])).toThrow();
    expect(() => runUpdateCli(["--major"])).toThrow();
  });
});
