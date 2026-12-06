import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ChangelogRelease,
  classifyCommitSubject,
  collectGitChangelog,
  detectRepoUrlFromCargoToml,
  extractSemverTag,
  formatChangelogMarkdown,
  generateChangelogFile,
  parseRepoUrlFromCargoToml,
  runChangelogCli,
  toFlatChangelogEntries,
} from "../tools/changelog.ts";

function runGitIn(cwd: string, args: string[]): void {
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
}

function createTempGitRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-changelog-"));
  runGitIn(dir, ["init", "-b", "main"]);
  runGitIn(dir, ["config", "user.name", "Test User"]);
  runGitIn(dir, ["config", "user.email", "test@example.com"]);
  return dir;
}

describe("changelog: classifyCommitSubject", () => {
  test("ANKRED 5 種コミット規約と内部ノイズ除外を正しく分類する", () => {
    expect(classifyCommitSubject("Add: 新機能を追加")).toEqual({
      category: "add",
      summary: "新機能を追加",
      rawSubject: "Add: 新機能を追加",
    });
    expect(classifyCommitSubject("Change(ui): レイアウトを調整")).toEqual({
      category: "change",
      summary: "レイアウトを調整",
      rawSubject: "Change(ui): レイアウトを調整",
    });
    expect(classifyCommitSubject("Fix: クラッシュを修正")).toEqual({
      category: "fix",
      summary: "クラッシュを修正",
      rawSubject: "Fix: クラッシュを修正",
    });
    expect(classifyCommitSubject("Remove: 旧スクリプトを削除")).toEqual({
      category: "remove",
      summary: "旧スクリプトを削除",
      rawSubject: "Remove: 旧スクリプトを削除",
    });
    expect(classifyCommitSubject("通常コミット")).toEqual({
      category: "other",
      summary: "通常コミット",
      rawSubject: "通常コミット",
    });

    expect(classifyCommitSubject("Dev: 内部整理")).toBeNull();
    expect(classifyCommitSubject("Init")).toBeNull();
    expect(classifyCommitSubject("Initial commit")).toBeNull();
    expect(classifyCommitSubject("Init: 初期化")).toBeNull();
    expect(classifyCommitSubject("v1.0.0-pre.2")).toBeNull();
    expect(classifyCommitSubject("temp")).toBeNull();
  });
});

describe("changelog: formatChangelogMarkdown / toFlatChangelogEntries", () => {
  const releases: ChangelogRelease[] = [
    {
      version: "v1.1.0",
      date: "2026-12-06",
      commits: [
        {
          hash: "a1b2c3d",
          date: "2026-12-06",
          category: "add",
          message: "Add: CHANGELOG 自動生成を追加",
          summary: "CHANGELOG 自動生成を追加",
        },
        {
          hash: "e4f5a6b",
          date: "2026-12-06",
          category: "remove",
          message: "Remove: 旧スクリプトを削除",
          summary: "旧スクリプトを削除",
        },
      ],
    },
    {
      version: "v1.0.0-pre.1",
      date: "2026-12-01",
      commits: [
        {
          hash: "1112223",
          date: "2026-12-01",
          category: "fix",
          message: "Fix: 境界値を修正",
          summary: "境界値を修正",
        },
      ],
    },
  ];

  test("Markdown 形式と GitHub コミットリンクを生成できる", () => {
    const md = formatChangelogMarkdown(releases, {
      repoUrl: "https://github.com/Ank-red/sample",
    });
    expect(md).toContain("# 更新履歴");
    expect(md).toContain("## [1.1.0] - 2026-12-06");
    expect(md).toContain(
      "- CHANGELOG 自動生成を追加 ([`a1b2c3d`](https://github.com/Ank-red/sample/commit/a1b2c3d))",
    );
    expect(md).toContain("### 🗑️ 削除");
    expect(md).toContain("## [1.0.0-pre.1] - 2026-12-01");
  });

  test("toFlatChangelogEntries は安定版タグのみ versionTag を付与する", () => {
    const flat = toFlatChangelogEntries(releases);
    expect(flat).toHaveLength(3);
    expect(flat[0]?.versionTag).toBe("1.1.0");
    expect(flat[1]?.versionTag).toBeUndefined();
    expect(flat[2]?.versionTag).toBeUndefined();
  });
});

describe("changelog: extractSemverTag", () => {
  test("同一コミットに複数タグがある場合は compareSemver で最も高い（安定版優先の）タグを採用する", () => {
    expect(
      extractSemverTag("HEAD -> main, tag: v1.0.0-pre.4, tag: v1.0.0", true),
    ).toBe("v1.0.0");
    expect(
      extractSemverTag("tag: v1.0.0-pre.2, tag: v1.0.0-pre.10", true),
    ).toBe("v1.0.0-pre.10");
    expect(extractSemverTag("tag: v1.0.0-pre.4, tag: v1.0.0", false)).toBe(
      "v1.0.0",
    );
    expect(extractSemverTag("tag: v1.0.0-pre.4", false)).toBeNull();
  });
});

describe("changelog: Cargo.toml repository 検出", () => {
  test("[package] の repository を単一・二重引用符どちらでも正規化抽出する", () => {
    const cargoDouble = `[package]
name = "pure-rust"
version = "0.1.0"
repository = "https://github.com/Ank-red/pure-rust.git/"

[dependencies]
repository = "https://example.com/ignored"
`;
    expect(parseRepoUrlFromCargoToml(cargoDouble)).toBe(
      "https://github.com/Ank-red/pure-rust",
    );

    const cargoSingle = `[package]
name = 'pure-rust'
repository = 'git+https://github.com/Ank-red/pure-rust.git'
`;
    expect(parseRepoUrlFromCargoToml(cargoSingle)).toBe(
      "https://github.com/Ank-red/pure-rust",
    );
  });
});

describe("changelog: Git 連携回帰テスト", () => {
  test("pendingReleaseTag 指定時は未タグ HEAD コミットを新バージョン見出しとして出力する", () => {
    const dir = createTempGitRepo();
    try {
      writeFileSync(
        path.join(dir, "Cargo.toml"),
        '[package]\nname = "demo"\nversion = "1.0.0"\nrepository = "https://github.com/Ank-red/demo"\n',
        "utf8",
      );
      runGitIn(dir, ["add", "Cargo.toml"]);
      runGitIn(dir, ["commit", "-m", "Add: 初期機能を追加"]);
      runGitIn(dir, [
        "tag",
        "-a",
        "v1.0.0-pre.1",
        "-m",
        "Release v1.0.0-pre.1",
      ]);

      writeFileSync(path.join(dir, "a.txt"), "hello\n", "utf8");
      runGitIn(dir, ["add", "a.txt"]);
      runGitIn(dir, ["commit", "-m", "Fix: 重大な不具合を修正"]);

      expect(detectRepoUrlFromCargoToml(dir)).toBe(
        "https://github.com/Ank-red/demo",
      );

      const res = generateChangelogFile({
        cwd: dir,
        outputFile: "README/CHANGELOG.md",
        pendingReleaseTag: "v1.0.0",
        pendingReleaseDate: "2026-12-07",
      });
      const md = readFileSync(res.outputPath, "utf8");
      expect(md).toContain("## [1.0.0] - 2026-12-07");
      expect(md).toContain("重大な不具合を修正");
      expect(md).toContain("https://github.com/Ank-red/demo/commit/");
      expect(md).not.toContain("## [Unreleased]");
      expect(md).toContain("## [1.0.0-pre.1]");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CLI フラグ未指定時は設定ファイルの includePrereleaseTags / includeUnreleased を維持し、--limit 0 で全件取得できる", () => {
    const dir = createTempGitRepo();
    try {
      writeFileSync(
        path.join(dir, "toolkit-dev.config.json"),
        JSON.stringify({
          changelog: {
            includePrereleaseTags: false,
            includeUnreleased: false,
          },
        }),
        "utf8",
      );
      runGitIn(dir, ["add", "toolkit-dev.config.json"]);
      runGitIn(dir, ["commit", "-m", "Add: 初回安定版機能"]);
      runGitIn(dir, ["tag", "v1.0.0"]);

      writeFileSync(path.join(dir, "b.txt"), "1\n", "utf8");
      runGitIn(dir, ["add", "b.txt"]);
      runGitIn(dir, ["commit", "-m", "Add: プレリリース機能"]);
      runGitIn(dir, ["tag", "v1.1.0-pre.1"]);

      writeFileSync(path.join(dir, "c.txt"), "2\n", "utf8");
      runGitIn(dir, ["add", "c.txt"]);
      runGitIn(dir, ["commit", "-m", "Fix: 未リリース修正"]);

      // CLI で --no-pre / --no-unreleased を未指定のまま実行しても設定ファイルの false が維持される
      runChangelogCli(["--cwd", dir, "--out", "OUT.md", "--limit", "0"]);
      const md = readFileSync(path.join(dir, "OUT.md"), "utf8");
      expect(md).toContain("## [1.0.0]");
      expect(md).not.toContain("1.1.0-pre.1");
      expect(md).not.toContain("[Unreleased]");

      // collectGitChangelog でも limit: 0 が無制限として動作する
      const all = collectGitChangelog({ cwd: dir, limit: 0 });
      expect(all.length).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
