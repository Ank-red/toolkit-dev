/**
 * ブラウザ・Worker・Node.js・Bun 共通の安全な Markdown → HTML・目次変換ヘルパー
 * (`@ankred/toolkit-dev/markdown`)
 *
 * `node:fs` や `Bun.` グローバルへ一切依存せず、ブラウザ上の CMS プレビューや Cloudflare Workers、
 * 静的サイト生成（Astro / Vite）で共通の XSS 遮断・危険 URL 無害化付き Markdown 変換を提供する。
 */
/** 抽出された見出し目次項目 */
export interface ReadmeTocItem {
  /** 見出しレベル（1〜4） */
  level: 1 | 2 | 3 | 4;
  /** 重複回避済みの HTML アンカー ID */
  id: string;
  /** プレーンテキスト化された見出し文字列 */
  text: string;
}
/** Markdown 変換結果 */
export interface RenderedReadmeResult {
  /** 先頭 H1 または最初の目次見出しタイトル */
  title: string;
  /** サニタイズ済みの HTML 断片 */
  html: string;
  /** 抽出された目次配列 */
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
/** `sanitizeReadmeUrl` のオプション */
export interface SanitizeReadmeUrlOptions {
  /** 相対パス（`./README/img/...` 等）を許可するか（既定: `true`） */
  allowRelative?: boolean;
  /** 相対パス解決用のベース URL（`https://` / `http://` または `/` 始まり） */
  imageBaseUrl?: string;
}
/** HTML 特殊文字をエスケープする */
export declare function escapeHtml(text: string): string;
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
