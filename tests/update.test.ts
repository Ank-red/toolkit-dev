import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  compareSemver,
  findPinnedCargoDeps,
  findPinnedPackageJsonDeps,
  parseLsRemoteTags,
  replacePinnedCargoTag,
  replacePinnedPackageJsonTag,
  runUpdate,
  selectLatestCompatibleTag,
} from "../tools/update.ts";

describe("update: compareSemver", () => {
  test("major / minor / patch の数値比較（先頭 v あり/なし両対応）", () => {
    expect(compareSemver("v1.0.0", "v1.0.0")).toBe(0);
    expect(compareSemver("1.0.0", "v1.0.0")).toBe(0);
    expect(compareSemver("v1.2.0", "v1.10.0")).toBeLessThan(0);
    expect(compareSemver("v2.0.0", "v1.9.9")).toBeGreaterThan(0);
    expect(compareSemver("v1.0.2", "v1.0.1")).toBeGreaterThan(0);
  });

  test("同一ベースでは安定版 > プレリリース（SemVer 2.0.0 準拠）", () => {
    expect(compareSemver("v1.0.0", "v1.0.0-pre.1")).toBeGreaterThan(0);
    expect(compareSemver("v1.0.0-rc.9", "v1.0.0")).toBeLessThan(0);
  });

  test("プレリリース同士は識別子辞書順 → 番号数値順で比較する", () => {
    expect(compareSemver("v1.0.0-alpha.1", "v1.0.0-beta.1")).toBeLessThan(0);
    expect(compareSemver("v1.0.0-pre.2", "v1.0.0-pre.10")).toBeLessThan(0);
    expect(compareSemver("v1.0.0-pre.4", "v1.0.0-pre.4")).toBe(0);
  });
});

describe("update: selectLatestCompatibleTag", () => {
  const remoteTags = [
    "v0.9.0",
    "v1.0.0-pre.1",
    "v1.0.0-pre.3",
    "v1.0.0-pre.4",
    "v1.0.0-pre.4^{}",
    "v1.0.0",
    "v1.1.0-pre.1",
    "v1.1.0",
    "v1.2.0-pre.1",
    "v2.0.0-pre.1",
    "v2.0.0",
    "non-semver-tag",
  ];

  test("プレリリース版からは安定版・プレリリース両方から同一メジャーの最新を選ぶ", () => {
    expect(selectLatestCompatibleTag("v1.0.0-pre.3", remoteTags)).toBe(
      "v1.2.0-pre.1",
    );
    expect(
      selectLatestCompatibleTag("v1.0.0-pre.3", [
        "v1.0.0-pre.3",
        "v1.0.0-pre.4",
        "v1.0.0",
      ]),
    ).toBe("v1.0.0");
  });

  test("安定版からは既定で安定版かつ同一メジャーの最新のみを選ぶ", () => {
    expect(selectLatestCompatibleTag("v1.0.0", remoteTags)).toBe("v1.1.0");
    expect(selectLatestCompatibleTag("v1.1.0", remoteTags)).toBeNull();
  });

  test("includePrerelease 指定時は安定版からでもプレリリースを候補に含める", () => {
    expect(
      selectLatestCompatibleTag("v1.1.0", remoteTags, {
        includePrerelease: true,
      }),
    ).toBe("v1.2.0-pre.1");
  });

  test("allowMajor 指定時はメジャー境界を跨いだ最新タグを選ぶ", () => {
    expect(
      selectLatestCompatibleTag("v1.1.0", remoteTags, { allowMajor: true }),
    ).toBe("v2.0.0");
    expect(
      selectLatestCompatibleTag("v1.0.0-pre.3", remoteTags, {
        allowMajor: true,
      }),
    ).toBe("v2.0.0");
  });

  test("任意のプレリリース識別子 (exp 等) でも候補フィルタと対称にプレリリース追従できる", () => {
    expect(
      selectLatestCompatibleTag("v1.0.0-exp.1", [
        "v1.0.0-exp.1",
        "v1.0.0-exp.2",
        "v1.0.0-pre.1",
      ]),
    ).toBe("v1.0.0-pre.1");
  });
});

describe("update: parseLsRemoteTags", () => {
  test("git ls-remote 出力からタグ名のみ抽出し peeled ref (^{}) を除外する", () => {
    const stdout = [
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\trefs/tags/v1.0.0-pre.1",
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\trefs/tags/v1.0.0-pre.1^{}",
      "cccccccccccccccccccccccccccccccccccccccc\trefs/tags/v1.0.0-pre.4",
      "dddddddddddddddddddddddddddddddddddddddd\trefs/heads/main",
      "",
    ].join("\r\n");

    expect(parseLsRemoteTags(stdout)).toEqual(["v1.0.0-pre.1", "v1.0.0-pre.4"]);
  });
});

describe("update: package.json 検出・ピンポイント置換", () => {
  const samplePkg = `{
  "name": "sample-app",
  "dependencies": {
    "@ankred/ui": "github:Ank-red/ui#v1.0.0-pre.1",
    "@ankred/local": "link:../local-pkg",
    "@ankred/file": "file:../file-pkg",
    "@ankred/ws": "workspace:*",
    "svelte": "^5.0.0"
  },
  "devDependencies": {
    "@ankred/toolkit-dev": "git+https://github.com/Ank-red/toolkit-dev.git#v1.0.0-pre.3"
  }
}
`;

  test("github: / git+https: のタグ固定依存のみ検出し link: / file: / workspace: はスキップする", () => {
    const deps = findPinnedPackageJsonDeps(samplePkg);
    expect(deps).toEqual([
      {
        section: "dependencies",
        name: "@ankred/ui",
        spec: "github:Ank-red/ui#v1.0.0-pre.1",
        gitUrl: "https://github.com/Ank-red/ui.git",
        currentTag: "v1.0.0-pre.1",
      },
      {
        section: "devDependencies",
        name: "@ankred/toolkit-dev",
        spec: "git+https://github.com/Ank-red/toolkit-dev.git#v1.0.0-pre.3",
        gitUrl: "https://github.com/Ank-red/toolkit-dev.git",
        currentTag: "v1.0.0-pre.3",
      },
    ]);
  });

  test("インデント・改行を維持したまま対象 spec のタグのみを置換する", () => {
    const updated = replacePinnedPackageJsonTag(
      samplePkg,
      "github:Ank-red/ui#v1.0.0-pre.1",
      "v1.0.0-pre.2",
    );
    expect(updated).toContain('"@ankred/ui": "github:Ank-red/ui#v1.0.0-pre.2"');
    expect(updated).toContain('"@ankred/local": "link:../local-pkg"');
    expect(updated).toContain(
      '"@ankred/toolkit-dev": "git+https://github.com/Ank-red/toolkit-dev.git#v1.0.0-pre.3"',
    );
  });
});

describe("update: Cargo.toml 検出・ピンポイント置換", () => {
  const sampleCargo = `[package]\r
name = "sample-app"\r
version = "1.0.0"\r
\r
[dependencies]\r
serde = { version = "1.0", features = ["derive"] }\r
# commented = { git = "https://github.com/Ank-red/ignored", tag = "v0.1.0" }\r
vr-overlay = { git = "https://github.com/Ank-red/vr-overlay.git", tag = "v0.1.0-pre.1", features = ["wgpu"] }\r
ankred-core = { tag = "v0.2.0", git = "https://github.com/Ank-red/ankred-core" }\r
`;

  test("GitHub タグ固定依存のみ検出しコメント行を除外する", () => {
    const deps = findPinnedCargoDeps(sampleCargo);
    expect(deps).toEqual([
      {
        name: "vr-overlay",
        gitUrl: "https://github.com/Ank-red/vr-overlay.git",
        currentTag: "v0.1.0-pre.1",
      },
      {
        name: "ankred-core",
        gitUrl: "https://github.com/Ank-red/ankred-core.git",
        currentTag: "v0.2.0",
      },
    ]);
  });

  test("CRLF や他属性を維持したまま指定クレートの tag 値のみを置換する", () => {
    const updated = replacePinnedCargoTag(
      sampleCargo,
      "vr-overlay",
      "v0.1.0-pre.1",
      "v0.1.0-pre.2",
    );
    expect(updated).toContain(
      'vr-overlay = { git = "https://github.com/Ank-red/vr-overlay.git", tag = "v0.1.0-pre.2", features = ["wgpu"] }\r\n',
    );
    expect(updated).toContain(
      'ankred-core = { tag = "v0.2.0", git = "https://github.com/Ank-red/ankred-core" }\r\n',
    );
  });

  test("複数行インラインテーブルおよび [dependencies.<name>] サブテーブル形式を検出・置換できる", () => {
    const complexCargo = `[package]
name = "complex-app"
version = "1.0.0"

[dependencies]
multiline-dep = {
  git = "https://github.com/Ank-red/multiline-dep.git",
  tag = "v1.0.0-pre.1", # コメント維持
  features = ["all"],
}

[dependencies.subtable-dep]
git = "https://github.com/Ank-red/subtable-dep"
tag = 'v0.3.0-pre.2'
`;

    expect(findPinnedCargoDeps(complexCargo)).toEqual([
      {
        name: "multiline-dep",
        gitUrl: "https://github.com/Ank-red/multiline-dep.git",
        currentTag: "v1.0.0-pre.1",
      },
      {
        name: "subtable-dep",
        gitUrl: "https://github.com/Ank-red/subtable-dep.git",
        currentTag: "v0.3.0-pre.2",
      },
    ]);

    const afterMultiline = replacePinnedCargoTag(
      complexCargo,
      "multiline-dep",
      "v1.0.0-pre.1",
      "v1.0.0-pre.2",
    );
    expect(afterMultiline).toContain('  tag = "v1.0.0-pre.2", # コメント維持');
    expect(afterMultiline).toContain("tag = 'v0.3.0-pre.2'");

    const afterSubtable = replacePinnedCargoTag(
      afterMultiline,
      "subtable-dep",
      "v0.3.0-pre.2",
      "v0.3.0",
    );
    expect(afterSubtable).toContain("tag = 'v0.3.0'");
  });

  test("同一クレートが複数セクションに存在する場合も全箇所を置換し、TOML コメント行・インラインコメント内のタグ文字列は破壊しない", () => {
    const multiSectionCargo = `[package]
name = "multi-app"
version = "1.0.0"

[dependencies] # メイン依存
# shared-crate = { git = "https://github.com/Ank-red/shared-crate", tag = "v0.1.0" }
shared-crate = { git = "https://github.com/Ank-red/shared-crate", tag = "v0.1.0" } # 以前は tag = "v0.1.0"

[dev-dependencies]
shared-crate = {
  git = "https://github.com/Ank-red/shared-crate",
  features = ["test-utils"], # 旧仕様 tag = "v0.1.0"
  tag = "v0.1.0", # コメント内 tag = "v0.1.0"
}

[target.'cfg(windows)'.dependencies.shared-crate]
git = "https://github.com/Ank-red/shared-crate"
# tag = "v0.1.0"
tag = "v0.1.0" # target 用 tag = "v0.1.0"
`;

    const updated = replacePinnedCargoTag(
      multiSectionCargo,
      "shared-crate",
      "v0.1.0",
      "v0.2.0",
    );

    // 3 箇所すべての実コードが置換されている
    expect(updated).toContain(
      'shared-crate = { git = "https://github.com/Ank-red/shared-crate", tag = "v0.2.0" } # 以前は tag = "v0.1.0"',
    );
    expect(updated).toContain(
      '  features = ["test-utils"], # 旧仕様 tag = "v0.1.0"',
    );
    expect(updated).toContain('  tag = "v0.2.0", # コメント内 tag = "v0.1.0"');
    expect(updated).toContain('tag = "v0.2.0" # target 用 tag = "v0.1.0"');
    // コメント行は一切変更されない
    expect(updated).toContain(
      '# shared-crate = { git = "https://github.com/Ank-red/shared-crate", tag = "v0.1.0" }',
    );
    expect(updated).toContain('# tag = "v0.1.0"');
  });
});

describe("update: runUpdate 複数セクション更新および失敗時ロールバック", () => {
  test("Cargo.toml に同一クレートが複数セクションで出現してもエラーにならず全箇所更新できる", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-update-multi-"));
    try {
      const cargoPath = path.join(dir, "Cargo.toml");
      writeFileSync(
        cargoPath,
        `[package]
name = "multi"
version = "0.1.0"

[dependencies]
shared = { git = "https://github.com/Ank-red/shared.git", tag = "v0.1.0-pre.1" }

[dev-dependencies]
shared = { git = "https://github.com/Ank-red/shared.git", tag = "v0.1.0-pre.1" }
`,
        "utf8",
      );

      const executed: string[][] = [];
      const res = runUpdate({
        cwd: dir,
        internalOnly: true,
        fetchTags: () => ["v0.1.0-pre.1", "v0.1.0-pre.2"],
        runCommand: (cmd) => {
          executed.push(cmd);
        },
      });

      expect(res.cargoTomlUpdated).toBe(true);
      expect(res.items.every((item) => item.status === "updated")).toBe(true);
      expect(executed).toEqual([["cargo", "update"]]);

      const after = readFileSync(cargoPath, "utf8");
      expect(after).not.toContain("v0.1.0-pre.1");
      expect(after.match(/v0\.1\.0-pre\.2/g)?.length).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bun update / cargo update 失敗時は package.json と Cargo.toml を実行前スナップショットへロールバックしてエラー再送出する", () => {
    const dir = mkdtempSync(
      path.join(tmpdir(), "toolkit-dev-update-rollback-"),
    );
    try {
      const pkgPath = path.join(dir, "package.json");
      const cargoPath = path.join(dir, "Cargo.toml");
      const originalPkg =
        '{\r\n  "name": "rb",\r\n  "dependencies": {\r\n    "@ankred/ui": "github:Ank-red/ui#v1.0.0-pre.1"\r\n  }\r\n}\r\n';
      const originalCargo =
        '[package]\r\nname = "rb"\r\nversion = "0.1.0"\r\n\r\n[dependencies]\r\ncore = { git = "https://github.com/Ank-red/core.git", tag = "v0.1.0-pre.1" }\r\n';

      writeFileSync(pkgPath, originalPkg, "utf8");
      writeFileSync(cargoPath, originalCargo, "utf8");

      let sawUpdatedBeforeFail = false;

      expect(() =>
        runUpdate({
          cwd: dir,
          fetchTags: (url) =>
            url.includes("/ui")
              ? ["v1.0.0-pre.1", "v1.0.0-pre.2"]
              : ["v0.1.0-pre.1", "v0.1.0-pre.2"],
          runCommand: (cmd) => {
            if (cmd[0] === "cargo") {
              // 失敗直前の時点では両ファイルが書き換え済みであることを確認
              sawUpdatedBeforeFail =
                readFileSync(pkgPath, "utf8").includes("v1.0.0-pre.2") &&
                readFileSync(cargoPath, "utf8").includes("v0.1.0-pre.2");
              throw new Error("cargo update failed");
            }
          },
        }),
      ).toThrow(/cargo update failed/);

      expect(sawUpdatedBeforeFail).toBe(true);
      expect(readFileSync(pkgPath, "utf8")).toBe(originalPkg);
      expect(readFileSync(cargoPath, "utf8")).toBe(originalCargo);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
