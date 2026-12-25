import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChangelogRelease } from "../src/changelog.ts";
import {
  classifyCommitSubject,
  collectGitChangelog,
  detectRepoUrlFromCargoToml,
  extractSemverTag,
  formatChangelogMarkdown,
  generateChangelogFile,
  parseRepoUrlFromCargoToml,
  runChangelogCli,
  toFlatChangelogEntries,
} from "../src/changelog.ts";
import { collectCommitsByTag } from "../src/commitHistory.ts";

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
    expect(classifyCommitSubject("Init:")).toBeNull();
    expect(classifyCommitSubject("Initial commit.")).toBeNull();
    expect(classifyCommitSubject("Temp: 作業途中")).toBeNull();
    expect(classifyCommitSubject("WIP")).toBeNull();
    expect(classifyCommitSubject("Initialize settings")).not.toBeNull();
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
  }, 30_000);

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
  }, 30_000);

  test("小数・負数の --limit や危険な --out パスを拒否し、非 Git ディレクトリでは既存 CHANGELOG を空上書きせずエラーにする", () => {
    const nonGitDir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-nongit-"));
    const emptyGitDir = createTempGitRepo();
    try {
      // 小数・負数 --limit 拒否
      expect(() =>
        runChangelogCli(["--cwd", emptyGitDir, "--limit", "1.5"]),
      ).toThrow(/0 以上の整数/);
      expect(() =>
        runChangelogCli(["--cwd", emptyGitDir, "--limit", "0.5"]),
      ).toThrow(/0 以上の整数/);
      expect(() =>
        collectGitChangelog({ cwd: emptyGitDir, limit: 1.5 }),
      ).toThrow(/0 以上の整数/);
      expect(() =>
        collectGitChangelog({ cwd: emptyGitDir, limit: -1 }),
      ).toThrow(/0 以上の整数/);

      // 危険な outputFile パス拒否
      expect(() =>
        generateChangelogFile({ cwd: emptyGitDir, outputFile: "../escape.md" }),
      ).toThrow();
      expect(() =>
        generateChangelogFile({
          cwd: emptyGitDir,
          outputFile: ".git/hooks/pre-commit",
        }),
      ).toThrow();

      // 未コミットの空リポジトリ（unborn HEAD）は安全に空配列を返す
      expect(collectGitChangelog({ cwd: emptyGitDir })).toEqual([]);

      // 非 Git ディレクトリでは既存 CHANGELOG を空上書きせず明示エラーを投げる
      const existingPath = path.join(nonGitDir, "CHANGELOG.md");
      writeFileSync(existingPath, "# 既存履歴を保護\n", "utf8");
      expect(() =>
        generateChangelogFile({
          cwd: nonGitDir,
          outputFile: "CHANGELOG.md",
        }),
      ).toThrow(/Git リポジトリの確認に失敗しました/);
      expect(readFileSync(existingPath, "utf8")).toBe("# 既存履歴を保護\n");
    } finally {
      rmSync(nonGitDir, { recursive: true, force: true });
      rmSync(emptyGitDir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("changelog: マージコミットに付いたタグの区切り", () => {
  test("PR マージ時にマージコミットへ付けたタグでもバージョンごとに正しく区切る（CLI 用・Vite 用の両方）", () => {
    const dir = createTempGitRepo();
    try {
      const commitFile = (file: string, msg: string) => {
        writeFileSync(path.join(dir, file), `${msg}\n`, "utf8");
        runGitIn(dir, ["add", file]);
        runGitIn(dir, ["commit", "-m", msg]);
      };
      const mergeBranch = (branch: string, msgs: string[], tag?: string) => {
        runGitIn(dir, ["switch", "-c", branch]);
        msgs.forEach((m, i) => commitFile(`${branch}-${i}.txt`, m));
        runGitIn(dir, ["switch", "main"]);
        runGitIn(dir, [
          "merge",
          "--no-ff",
          "-m",
          `Merge pull request from ${branch}`,
          branch,
        ]);
        if (tag) runGitIn(dir, ["tag", "-a", tag, "-m", tag]);
      };

      commitFile("init.txt", "Add: 最初の機能");
      runGitIn(dir, ["tag", "-a", "v1.0.0-pre.1", "-m", "pre.1"]);
      mergeBranch(
        "feat-a",
        ["Add: 二つ目の機能", "Fix: 二つ目の不具合"],
        "v1.0.0-pre.2",
      );
      mergeBranch("feat-b", ["Change: 三つ目の変更"], "v1.0.0-pre.3");
      mergeBranch("feat-c", ["Remove: 未リリースの削除"]);

      const expected = [
        ["開発中 (未リリース)", ["未リリースの削除"]],
        ["v1.0.0-pre.3", ["三つ目の変更"]],
        ["v1.0.0-pre.2", ["二つ目の不具合", "二つ目の機能"]],
        ["v1.0.0-pre.1", ["最初の機能"]],
      ];
      const shape = (
        releases: ReadonlyArray<{
          version: string;
          commits: ReadonlyArray<{ summary: string }>;
        }>,
      ) => releases.map((r) => [r.version, r.commits.map((c) => c.summary)]);

      expect(shape(collectGitChangelog({ cwd: dir }))).toEqual(expected);
      expect(shape(collectGitChangelog({ cwd: dir, strict: false }))).toEqual(
        expected,
      );

      const pending = collectGitChangelog({
        cwd: dir,
        pendingReleaseTag: "1.0.0-pre.4",
        pendingReleaseDate: "2026-12-11",
      });
      expect(pending[0]?.version).toBe("v1.0.0-pre.4");
      expect(pending[0]?.date).toBe("2026-12-11");

      const limited = collectGitChangelog({ cwd: dir, limit: 2 });
      expect(shape(limited)).toEqual([
        ["開発中 (未リリース)", ["未リリースの削除"]],
        ["v1.0.0-pre.3", ["三つ目の変更"]],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("collectCommitsByTag は非線形タグ履歴やバックポートで重複ハッシュが返っても初出タグにのみ帰属させる", () => {
    const runGit = (args: string[]): string | null => {
      if (args[0] === "for-each-ref") {
        return ["v1.0.0\x1fcommit1\x1f", "v2.0.0\x1fcommit2\x1f"].join("\n");
      }
      if (args[0] === "log" && args[1] === "-1") {
        return "2026-12-01";
      }
      if (args[0] === "log" && args[1] === "--no-merges") {
        const range = args[4];
        if (range === "commit1") {
          return "aaa1111\x1f2026-12-01\x1fAdd: 初期機能\x1e";
        }
        if (range === "commit1..commit2") {
          return [
            "bbb2222\x1f2026-12-02\x1fFix: v2 修正\x1e",
            "aaa1111\x1f2026-12-01\x1fAdd: 初期機能\x1e",
          ].join("");
        }
        if (range === "commit2..HEAD") {
          return "bbb2222\x1f2026-12-02\x1fFix: v2 修正\x1e";
        }
      }
      return "";
    };

    const ranges = collectCommitsByTag(runGit, {
      includePrereleaseTags: true,
      limit: 0,
    });
    const allHashes = ranges.flatMap((r) => r.commits.map((c) => c.hash));
    expect(allHashes).toEqual(["bbb2222", "aaa1111"]);
  });

  test("350 件超の Dev コミットがあっても最古タグのユーザー向け履歴を保持し、limit は分類後件数へ適用する", () => {
    const dir = createTempGitRepo();
    try {
      writeFileSync(path.join(dir, "README.md"), "init\n", "utf8");
      runGitIn(dir, ["add", "README.md"]);
      runGitIn(dir, ["commit", "-m", "Add: 最古タグの機能"]);
      runGitIn(dir, ["tag", "v1.0.0"]);

      const lines: string[] = [];
      let mark = 1;
      for (let i = 0; i < 360; i += 1) {
        const msg = `Dev: 内部作業 ${i}`;
        const content = `step ${i}\n`;
        const contentBytes = Buffer.byteLength(content, "utf8");
        const msgBytes = Buffer.byteLength(msg, "utf8");
        lines.push("commit refs/heads/main");
        lines.push(`mark :${mark}`);
        lines.push(`committer Test <test@example.com> ${1700000000 + i} +0000`);
        lines.push(`data ${msgBytes}`);
        lines.push(msg);
        if (i === 0) {
          lines.push("from refs/heads/main^0");
        }
        lines.push("M 100644 inline dev.txt");
        lines.push(`data ${contentBytes}`);
        lines.push(content);
        mark += 1;
      }
      const importProc = Bun.spawnSync(["git", "fast-import", "--quiet"], {
        cwd: dir,
        stdin: Buffer.from(`${lines.join("\n")}\n`, "utf8"),
        stdout: "pipe",
        stderr: "pipe",
      });
      if (importProc.exitCode !== 0) {
        throw new Error(new TextDecoder().decode(importProc.stderr));
      }
      runGitIn(dir, ["reset", "--hard", "HEAD"]);

      const res = generateChangelogFile({
        cwd: dir,
        outputFile: "README/CHANGELOG.md",
      });
      const md = readFileSync(res.outputPath, "utf8");
      expect(md).toContain("## [1.0.0]");
      expect(md).toContain("最古タグの機能");

      const filtered = collectGitChangelog({ cwd: dir, limit: 1 });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]?.version).toBe("v1.0.0");
      expect(filtered[0]?.commits[0]?.summary).toBe("最古タグの機能");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
