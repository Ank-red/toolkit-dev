import { describe, expect, test } from "bun:test";
import {
  type ChangelogRelease,
  classifyCommitSubject,
  formatChangelogMarkdown,
  toFlatChangelogEntries,
} from "../tools/changelog.ts";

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
