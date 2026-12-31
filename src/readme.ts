/**
 * ルート `README.md` の安全 HTML 変換・目次抽出ヘルパー (`@ankred/toolkit-dev/readme`)
 *
 * 外部ランタイム依存を持たず、Node.js / Bun の双方でそのまま動作する。 生 HTML タグや危険な URL
 * スキームを確実に無害化し、アプリ内ヘルプ／ガイド表示用の HTML 断片と目次（TOC）配列を生成する。 ブラウザ／Worker 環境からは
 * `node:fs` 非依存の `@ankred/toolkit-dev/markdown` を利用できる。
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type {
  ReadmeTocItem,
  RenderedReadmeResult,
  RenderReadmeOptions,
  SanitizeReadmeUrlOptions,
} from "./markdown.ts";
import { renderSafeReadmeMarkdown, sanitizeReadmeUrl } from "./markdown.ts";
import { HAS_CONTROL_CHAR_RE } from "./readmeInline.ts";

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

function resolveSafeReadmeFile(cwd: string, readmeFile: string): string {
  const trimmed = readmeFile.trim();
  if (!trimmed || HAS_CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error(`不正な README ファイルパスです: ${readmeFile}`);
  }

  if (path.isAbsolute(trimmed)) {
    throw new Error(`README ファイルに絶対パスは指定できません: ${readmeFile}`);
  }

  const normalizedRel = trimmed.replace(/\\/g, "/");
  const segments = normalizedRel.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new Error(
      `README ファイルパスで上位ディレクトリ参照 (..) は禁止されています: ${readmeFile}`,
    );
  }

  const resolvedCwd = path.resolve(cwd);
  const resolvedPath = path.resolve(resolvedCwd, normalizedRel);
  const rel = path.relative(resolvedCwd, resolvedPath).replace(/\\/g, "/");
  if (
    !rel ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith("../") ||
    path.isAbsolute(rel)
  ) {
    throw new Error(
      `README ファイルパスが基準ディレクトリ外を指しています: ${readmeFile}`,
    );
  }

  return resolvedPath;
}

/**
 * 指定ディレクトリ配下の `README.md` を安全に読み込み、HTML と TOC へ変換する
 *
 * ファイルが存在しない場合は `{ title: "", html: "", toc: [] }` を返す。
 */
export function loadAndRenderAppReadme(
  options: LoadAppReadmeOptions = {},
): RenderedReadmeResult {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const readmeFile = options.readmeFile ?? "README.md";
  const resolvedPath = resolveSafeReadmeFile(cwd, readmeFile);

  if (!existsSync(resolvedPath)) {
    return { title: "", html: "", toc: [] };
  }

  const realCwd = realpathSync(cwd);
  const realTarget = realpathSync(resolvedPath);
  const realRel = path.relative(realCwd, realTarget).replace(/\\/g, "/");
  if (
    !realRel ||
    realRel === "." ||
    realRel === ".." ||
    realRel.startsWith("../") ||
    path.isAbsolute(realRel)
  ) {
    throw new Error(
      `シンボリックリンクにより基準ディレクトリ外を参照しています: ${readmeFile}`,
    );
  }

  if (!statSync(realTarget).isFile()) {
    return { title: "", html: "", toc: [] };
  }

  const markdown = readFileSync(realTarget, "utf8");
  return renderSafeReadmeMarkdown(markdown, {
    imageBaseUrl: options.imageBaseUrl,
    linkBaseUrl: options.linkBaseUrl,
    minHeadingLevel: options.minHeadingLevel,
  });
}
