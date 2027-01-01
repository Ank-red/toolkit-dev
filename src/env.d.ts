/** コミット変更履歴の分類カテゴリ */
type AppChangelogCategory = "add" | "change" | "fix" | "remove" | "other";

/** 1 コミット分の変更履歴レコード */
interface AppChangelogCommitEntry {
  hash: string;
  date: string;
  category: AppChangelogCategory;
  message: string;
  summary: string;
}

/** タグ単位でまとめた変更履歴リリース */
interface AppChangelogRelease {
  version: string;
  date: string;
  commits: AppChangelogCommitEntry[];
}

/** フラット配列形式の変更履歴エントリ（`changelogFormat: "flat"` 用） */
interface AppFlatCommitEntry {
  hash: string;
  date: string;
  subject: string;
  versionTag?: string;
}

/** README から抽出された見出し目次項目 */
interface AppReadmeTocItem {
  level: 1 | 2 | 3 | 4;
  id: string;
  text: string;
}

/**
 * アプリごとの注入定数型オーバーライド用インターフェース
 *
 * `changelogFormat: "flat"` を使用する場合は `changelog: AppFlatCommitEntry[]`
 * を宣言して上書きできる。
 */
interface AnkredAppEnvOverrides {}

declare const __APP_TITLE__: string;
declare const __APP_VERSION__: string;
declare const __APP_HOMEPAGE__: string;
declare const __APP_DESCRIPTION__: string;
declare const __APP_AUTHOR_NAME__: string;
declare const __APP_AUTHOR_URL__: string;
declare const __APP_REPOSITORY_URL__: string;
declare const __APP_REPOSITORY_NAME__: string;
declare const __APP_LICENSE__: string;
declare const __APP_CHANGELOG__: AnkredAppEnvOverrides extends {
  changelog: infer T;
}
  ? T
  : AppChangelogRelease[];
declare const __APP_README_HTML__: string;
declare const __APP_README_TOC__: AppReadmeTocItem[];
