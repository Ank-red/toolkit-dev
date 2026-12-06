import { describe, expect, test } from "bun:test";
import {
  formatReleaseNotes,
  isPrereleaseTag,
  parseCommitLines,
  resolvePreviousStableTag,
} from "../tools/releaseNotes.ts";

describe("releaseNotes: isPrereleaseTag", () => {
  test("明示的なプレリリースチャネルのみ true を返す", () => {
    expect(isPrereleaseTag("v1.0.0-pre.1")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-alpha.1")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-beta.2")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-rc.1")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-canary.20261205")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-nightly.1")).toBe(true);
  });

  test("安定版やプレリリース以外のハイフン付きタグは false を返す", () => {
    expect(isPrereleaseTag("v1.0.0")).toBe(false);
    expect(isPrereleaseTag("v1.3.1")).toBe(false);
    expect(isPrereleaseTag("v1.3.1-hotfix")).toBe(false);
    expect(isPrereleaseTag("v1.3.1-machirun")).toBe(false);
  });
});

describe("releaseNotes: formatReleaseNotes", () => {
  test("プレフィックス分類・内部コミット除外・intro/footer 挿入が正しく機能する", () => {
    const raw = [
      "a1b2c3d|Add: 新しいマップモードを追加",
      "b2c3d4e|Change: 読み込み速度を改善",
      "c3d4e5f|Fix: 起動時のクラッシュを修正",
      "d4e5f6a|Dev: CI 設定を調整",
      "e5f6a7b|Chore: 依存関係を更新",
      "f6a7b8c|1.0.2",
      "1111111|temp",
      "2222222|Remove: 旧設定ファイルを削除",
      "3333333|Init",
      "4444444|Initial commit",
      "5555555|Init: リポジトリ初期化",
    ].join("\n");

    const commits = parseCommitLines(raw);
    const md = formatReleaseNotes(commits, {
      intro: "アプリの最新リリースです。",
      footer: "詳細はドキュメントを参照してください。",
    });

    expect(md).toContain("アプリの最新リリースです。");
    expect(md).toContain("### ✨ 追加\n- 新しいマップモードを追加 (`a1b2c3d`)");
    expect(md).toContain("### 🛠️ 変更・改善\n- 読み込み速度を改善 (`b2c3d4e`)");
    expect(md).toContain("### 🐛 修正\n- 起動時のクラッシュを修正 (`c3d4e5f`)");
    expect(md).toContain("### 🗑️ 削除\n- 旧設定ファイルを削除 (`2222222`)");
    expect(md).not.toContain("CI 設定を調整");
    expect(md).not.toContain("依存関係を更新");
    expect(md).not.toContain("1.0.2");
    expect(md).not.toContain("temp");
    expect(md).toContain("詳細はドキュメントを参照してください。");
  });
});

describe("releaseNotes: resolvePreviousStableTag", () => {
  test("安定版タグに対してプレリリースを飛ばし直前の安定版タグを返す", () => {
    const tags = ["v1.4.0", "v1.4.0-pre.2", "v1.4.0-pre.1", "v1.3.2", "v1.3.1"];
    expect(resolvePreviousStableTag("v1.4.0", tags)).toBe("v1.3.2");
    expect(resolvePreviousStableTag("v1.4.0-pre.2", tags)).toBeNull();
  });
});
