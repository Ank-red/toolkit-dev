/**
 * ルート `README.md` の安全 HTML 変換・目次抽出ヘルパー (`@ankred/toolkit-dev/readme`)
 *
 * 外部ランタイム依存を持たず、Node.js / Bun の双方でそのまま動作する。 生 HTML タグや危険な URL
 * スキームを確実に無害化し、アプリ内ヘルプ／ガイド表示用の HTML 断片と目次（TOC）配列を生成する。 ブラウザ／Worker 環境からは
 * `node:fs` 非依存の `@ankred/toolkit-dev/markdown` を利用できる。
 */
import type {
  ReadmeTocItem,
  RenderedReadmeResult,
  RenderReadmeOptions,
  SanitizeReadmeUrlOptions,
} from "./markdown.js";
import { renderSafeReadmeMarkdown, sanitizeReadmeUrl } from "./markdown.js";
export { renderSafeReadmeMarkdown, sanitizeReadmeUrl };
export type {
  ReadmeTocItem,
  RenderedReadmeResult,
  RenderReadmeOptions,
  SanitizeReadmeUrlOptions,
};
/** `loadAndRenderAppReadme` のオプション */
export interface LoadAppReadmeOptions extends RenderReadmeOptions {
  /** 基準ディレクトリ（既定: `process.cwd()`） */
  cwd?: string;
  /** 読み込む README の相対ファイルパス（既定: `"README.md"`） */
  readmeFile?: string;
}
/**
 * 指定ディレクトリ配下の `README.md` を安全に読み込み、HTML と TOC へ変換する
 *
 * ファイルが存在しない場合は `{ title: "", html: "", toc: [] }` を返す。
 */
export declare function loadAndRenderAppReadme(
  options?: LoadAppReadmeOptions,
): RenderedReadmeResult;
