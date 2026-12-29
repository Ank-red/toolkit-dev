/** 抽出された見出し目次項目 */
export interface ReadmeTocItem {
  level: 1 | 2 | 3 | 4;
  id: string;
  text: string;
}

/** Markdown 変換結果 */
export interface RenderedReadmeResult {
  title: string;
  html: string;
  toc: ReadmeTocItem[];
}

/** `renderSafeReadmeMarkdown` のオプション */
export interface RenderReadmeOptions {
  /** 相対画像パスを解決するためのベース URL（`https://` / `http://` または `/` 始まり） */
  imageBaseUrl?: string;
  /** 相対ドキュメントリンクを解決するためのベース URL（`https://` / `http://` または `/` 始まり） */
  linkBaseUrl?: string;
  /** 出力 HTML の最小見出しレベル（例: `2` を指定すると `#` → `<h2>` へシフトする、既定: `1`） */
  minHeadingLevel?: 1 | 2 | 3 | 4;
}

/** `loadAndRenderAppReadme` のオプション */
export interface LoadAppReadmeOptions extends RenderReadmeOptions {
  /** 基準ディレクトリ（既定: `process.cwd()`） */
  cwd?: string;
  /** 読み込む README の相対ファイルパス（既定: `"README.md"`） */
  readmeFile?: string;
}

/** `sanitizeReadmeUrl` のオプション */
export interface SanitizeReadmeUrlOptions {
  /** 相対パス（`./README/img/...` 等）を許可するか（既定: `true`） */
  allowRelative?: boolean;
  /** 相対パス解決用のベース URL（`https://` / `http://` または `/` 始まり） */
  imageBaseUrl?: string;
}

/** README 内のリンク・画像 URL を厳格にサニタイズし、危険な URL は `null` を返す */
export declare function sanitizeReadmeUrl(
  rawUrl: string,
  options?: SanitizeReadmeUrlOptions,
): string | null;

/** Markdown 文字列を XSS 遮断付きの安全な HTML 断片と目次（TOC）へ変換する */
export declare function renderSafeReadmeMarkdown(
  markdown: string,
  options?: RenderReadmeOptions,
): RenderedReadmeResult;

/** 指定ディレクトリ配下の `README.md` を安全に読み込み、HTML と TOC へ変換する */
export declare function loadAndRenderAppReadme(
  options?: LoadAppReadmeOptions,
): RenderedReadmeResult;
