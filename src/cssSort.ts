/**
 * CSS プロパティ宣言の論理グループ自動ソートエンジン (`@ankred/toolkit-dev/cssSort`)
 *
 * 外部パッケージ（`stylelint` 等）に依存せず、`.css` 単体ファイルおよび `.svelte` / `.astro` 内の
 * `<style>` ブロックに含まれる CSS 宣言を論理グループ順に整列する。
 *
 * 安全不変条件:
 *
 * - カスタムプロパティ（`--*`）→ `all` → 配置 → 表示・Flex/Grid → ボックスモデル → 文字組版 → 視覚装飾 →
 *   変形・遷移・操作 の順。
 * - ショートハンドは対応するロングハンドより常に前へ配置する（`inset` → `top`、`border` → `border-bottom` 等）。
 * - ベンダープレフィックス付き宣言（`-webkit-*` 等）は対応する標準プロパティの直前へ隣接配置する。
 * - 同一プロパティ名の重複フォールバック宣言（`height: 100vh; height: 100dvh;` 等）は元の記述順序を維持する。
 * - ネスト規則（`& ... { ... }` / `@media ... { ... }`）を跨いだ宣言移動は行わず、連続する宣言ランごとに整列する。
 * - すでに整列済みのブロックは 1 バイトも変更せず元の文字列を保持する（`bun fmt` との完全べき等性）。
 */

import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { isExcludedScanDir } from "./architecture.ts";
import { compareAscii } from "./configSort.ts";

/** CSS プロパティのソート比較キー */
export interface CssPropertySortKey {
  /** 大分類（0: `--*` カスタムプロパティ, 1: 標準登録プロパティ, 2: 未登録プロパティ） */
  readonly tier: 0 | 1 | 2;
  /** 標準登録プロパティの論理順序インデックス */
  readonly orderIndex: number;
  /** ベンダープレフィックスを除いた小文字プロパティ名 */
  readonly unprefixed: string;
  /** ベンダープレフィックス順位（`-webkit-`: -4, `-moz-`: -3, `-ms-`: -2, `-o-`: -1, 標準: 0） */
  readonly vendorRank: number;
}

/** リポジトリ内 CSS ソートの実行オプション */
export interface SortRepositoryCssOptions {
  /** 対象リポジトリのルートディレクトリ（既定: カレント） */
  readonly dir?: string;
  /** ファイルを書き換えず未整列ファイルの検出のみ行うか（既定: `false`） */
  readonly check?: boolean;
  /** 追加で除外する相対パス接頭辞の一覧 */
  readonly ignorePaths?: readonly string[];
}

/** リポジトリ内 CSS ソートの実行結果 */
export interface SortRepositoryCssResult {
  /** 走査した対象ファイル数 */
  readonly scannedFiles: number;
  /** 更新された（`check: true` 時は未整列だった）相対ファイルパス一覧 */
  readonly changedFiles: string[];
}

const EXTRA_EXCLUDED_CSS_SORT_DIRS: ReadonlySet<string> = new Set([
  "dev-dist",
  "public",
]);

/** Recess / SMACSS 準拠かつショートハンド先行を保証した標準 CSS プロパティ順序表 */
export const CSS_LOGICAL_PROPERTY_ORDER: readonly string[] = [
  // 1. リセット・生成コンテンツ
  "all",
  "composes",
  "content",
  "quotes",
  "counter-reset",
  "counter-increment",
  "counter-set",

  // 2. 配置・重なり順
  "position",
  "inset",
  "inset-block",
  "inset-block-start",
  "inset-block-end",
  "inset-inline",
  "inset-inline-start",
  "inset-inline-end",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "float",
  "clear",
  "isolation",

  // 3. 表示・コンテナ・Flexbox / Grid
  "display",
  "visibility",
  "contain",
  "contain-intrinsic-size",
  "contain-intrinsic-width",
  "contain-intrinsic-height",
  "container",
  "container-type",
  "container-name",
  "content-visibility",
  "flex",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "flex-flow",
  "flex-direction",
  "flex-wrap",
  "grid",
  "grid-template",
  "grid-template-rows",
  "grid-template-columns",
  "grid-template-areas",
  "grid-auto-rows",
  "grid-auto-columns",
  "grid-auto-flow",
  "grid-area",
  "grid-row",
  "grid-row-start",
  "grid-row-end",
  "grid-column",
  "grid-column-start",
  "grid-column-end",
  "place-content",
  "align-content",
  "justify-content",
  "place-items",
  "align-items",
  "justify-items",
  "place-self",
  "align-self",
  "justify-self",
  "order",
  "gap",
  "row-gap",
  "column-gap",
  "columns",
  "column-width",
  "column-count",
  "column-fill",
  "column-span",
  "column-rule",
  "column-rule-width",
  "column-rule-style",
  "column-rule-color",

  // 4. ボックスモデル（寸法・余白・はみ出し・スクロール）
  "box-sizing",
  "aspect-ratio",
  "inline-size",
  "min-inline-size",
  "max-inline-size",
  "width",
  "min-width",
  "max-width",
  "block-size",
  "min-block-size",
  "max-block-size",
  "height",
  "min-height",
  "max-height",
  "object-fit",
  "object-position",
  "margin",
  "margin-block",
  "margin-block-start",
  "margin-block-end",
  "margin-inline",
  "margin-inline-start",
  "margin-inline-end",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-block",
  "padding-block-start",
  "padding-block-end",
  "padding-inline",
  "padding-inline-start",
  "padding-inline-end",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "overflow",
  "overflow-block",
  "overflow-inline",
  "overflow-x",
  "overflow-y",
  "overflow-clip-margin",
  "overscroll-behavior",
  "overscroll-behavior-block",
  "overscroll-behavior-inline",
  "overscroll-behavior-x",
  "overscroll-behavior-y",
  "scroll-behavior",
  "scroll-snap-type",
  "scroll-snap-align",
  "scroll-snap-stop",
  "scroll-margin",
  "scroll-margin-top",
  "scroll-margin-right",
  "scroll-margin-bottom",
  "scroll-margin-left",
  "scroll-padding",
  "scroll-padding-top",
  "scroll-padding-right",
  "scroll-padding-bottom",
  "scroll-padding-left",
  "scrollbar-gutter",
  "scrollbar-width",
  "scrollbar-color",

  // 5. タイポグラフィ・リスト・テーブル
  "font",
  "font-family",
  "font-size",
  "font-size-adjust",
  "font-style",
  "font-weight",
  "font-stretch",
  "font-variant",
  "font-variant-numeric",
  "font-feature-settings",
  "font-variation-settings",
  "font-optical-sizing",
  "font-synthesis",
  "line-height",
  "line-clamp",
  "letter-spacing",
  "word-spacing",
  "tab-size",
  "text-align",
  "text-align-last",
  "text-indent",
  "text-justify",
  "text-transform",
  "text-rendering",
  "text-decoration",
  "text-decoration-line",
  "text-decoration-style",
  "text-decoration-color",
  "text-decoration-thickness",
  "text-underline-offset",
  "text-underline-position",
  "text-emphasis",
  "text-shadow",
  "text-overflow",
  "text-wrap",
  "vertical-align",
  "direction",
  "unicode-bidi",
  "writing-mode",
  "white-space",
  "word-break",
  "word-wrap",
  "overflow-wrap",
  "hyphens",
  "list-style",
  "list-style-position",
  "list-style-type",
  "list-style-image",
  "table-layout",
  "border-collapse",
  "border-spacing",
  "caption-side",
  "empty-cells",

  // 6. 視覚装飾（色・背景・枠線・影・フィルタ）
  "color-scheme",
  "accent-color",
  "caret-color",
  "color",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "background",
  "background-color",
  "background-image",
  "background-repeat",
  "background-attachment",
  "background-position",
  "background-position-x",
  "background-position-y",
  "background-clip",
  "background-origin",
  "background-size",
  "background-blend-mode",
  "mask",
  "mask-image",
  "mask-mode",
  "mask-repeat",
  "mask-position",
  "mask-clip",
  "mask-origin",
  "mask-size",
  "mask-composite",
  "clip-path",
  "border",
  "border-width",
  "border-style",
  "border-color",
  "border-block",
  "border-block-width",
  "border-block-style",
  "border-block-color",
  "border-block-start",
  "border-block-start-width",
  "border-block-start-style",
  "border-block-start-color",
  "border-block-end",
  "border-block-end-width",
  "border-block-end-style",
  "border-block-end-color",
  "border-inline",
  "border-inline-width",
  "border-inline-style",
  "border-inline-color",
  "border-inline-start",
  "border-inline-start-width",
  "border-inline-start-style",
  "border-inline-start-color",
  "border-inline-end",
  "border-inline-end-width",
  "border-inline-end-style",
  "border-inline-end-color",
  "border-top",
  "border-top-width",
  "border-top-style",
  "border-top-color",
  "border-right",
  "border-right-width",
  "border-right-style",
  "border-right-color",
  "border-bottom",
  "border-bottom-width",
  "border-bottom-style",
  "border-bottom-color",
  "border-left",
  "border-left-width",
  "border-left-style",
  "border-left-color",
  "border-radius",
  "border-start-start-radius",
  "border-start-end-radius",
  "border-end-end-radius",
  "border-end-start-radius",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "border-image",
  "border-image-source",
  "border-image-slice",
  "border-image-width",
  "border-image-outset",
  "border-image-repeat",
  "outline",
  "outline-width",
  "outline-style",
  "outline-color",
  "outline-offset",
  "box-shadow",
  "mix-blend-mode",
  "opacity",
  "filter",
  "backdrop-filter",

  // 7. 変形・遷移・アニメーション・操作性
  "perspective",
  "perspective-origin",
  "backface-visibility",
  "transform",
  "transform-box",
  "transform-origin",
  "transform-style",
  "translate",
  "rotate",
  "scale",
  "view-transition-name",
  "will-change",
  "transition",
  "transition-property",
  "transition-duration",
  "transition-timing-function",
  "transition-delay",
  "transition-behavior",
  "animation",
  "animation-name",
  "animation-duration",
  "animation-timing-function",
  "animation-delay",
  "animation-iteration-count",
  "animation-direction",
  "animation-fill-mode",
  "animation-play-state",
  "animation-timeline",
  "appearance",
  "resize",
  "cursor",
  "pointer-events",
  "touch-action",
  "user-select",
  "app-region",
];

const PROPERTY_RANK_MAP: ReadonlyMap<string, number> = new Map(
  CSS_LOGICAL_PROPERTY_ORDER.map((name, index) => [name, index]),
);

const VENDOR_PREFIX_RANKS: Readonly<Record<string, number>> = {
  webkit: -4,
  moz: -3,
  ms: -2,
  o: -1,
};

const VALID_CSS_PROP_RE = /^(?:--[A-Za-z0-9_-]+|-?[A-Za-z][A-Za-z0-9_-]*)$/;
const SKIP_BLOCK_AT_RULE_RE = /^@(?:font-face|property|counter-style|page)\b/i;
const PREPROCESSOR_STYLE_LANG_RE =
  /\blang\s*=\s*["']?(?:scss|sass|less|stylus|postcss)\b/i;

/** CSS プロパティ名から論理グループ比較用のソートキーを算出する */
export function computeCssPropertySortKey(
  propName: string,
): CssPropertySortKey {
  const lower = propName.trim().toLowerCase();
  if (lower.startsWith("--")) {
    return { tier: 0, orderIndex: 0, unprefixed: lower, vendorRank: 0 };
  }

  let unprefixed = lower;
  let vendorRank = 0;
  const vendorMatch = /^-(webkit|moz|ms|o)-(.+)$/.exec(lower);
  if (vendorMatch?.[1] && vendorMatch[2]) {
    vendorRank = VENDOR_PREFIX_RANKS[vendorMatch[1]] ?? -1;
    unprefixed = vendorMatch[2];
  }

  const orderIndex = PROPERTY_RANK_MAP.get(unprefixed);
  if (orderIndex !== undefined) {
    return { tier: 1, orderIndex, unprefixed, vendorRank };
  }
  return { tier: 2, orderIndex: 0, unprefixed, vendorRank };
}

/** 2 つの `CssPropertySortKey` を決定論的に比較する */
export function compareCssPropertySortKeys(
  a: CssPropertySortKey,
  b: CssPropertySortKey,
): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.tier === 1) {
    if (a.orderIndex !== b.orderIndex) return a.orderIndex - b.orderIndex;
  } else {
    const cmp = compareAscii(a.unprefixed, b.unprefixed);
    if (cmp !== 0) return cmp;
  }
  return a.vendorRank - b.vendorRank;
}

function skipCssQuotedString(css: string, startQuoteIdx: number): number {
  const quote = css[startQuoteIdx];
  let i = startQuoteIdx + 1;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return css.length;
}

function skipCssComment(css: string, startIdx: number): number {
  const closeIdx = css.indexOf("*/", startIdx + 2);
  return closeIdx < 0 ? css.length : closeIdx + 2;
}

function findMatchingBrace(
  css: string,
  openBraceIdx: number,
  limit: number,
): number {
  let depth = 1;
  let i = openBraceIdx + 1;
  while (i < limit && depth > 0) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      i = skipCssQuotedString(css, i);
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i = Math.min(limit, skipCssComment(css, i));
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    i += 1;
  }
  return depth === 0 ? i - 1 : -1;
}

function stripCssCommentsSimple(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

function consumeSameLineTrailingTrivia(
  css: string,
  afterSemiIdx: number,
  limit: number,
): number {
  let cursor = afterSemiIdx;
  while (cursor < limit) {
    const wsStart = cursor;
    while (cursor < limit && (css[cursor] === " " || css[cursor] === "\t")) {
      cursor += 1;
    }
    if (css[cursor] === "/" && css[cursor + 1] === "*") {
      const commentEnd = skipCssComment(css, cursor);
      if (
        commentEnd <= limit &&
        !css.slice(cursor, commentEnd).includes("\n")
      ) {
        cursor = commentEnd;
        continue;
      }
    }
    return wsStart === afterSemiIdx ? afterSemiIdx : wsStart;
  }
  return cursor;
}

function splitLeadingTrivia(trivia: string): {
  leadingGap: string;
  attachedComments: string;
} {
  const firstCommentIdx = trivia.indexOf("/*");
  if (firstCommentIdx < 0) {
    return { leadingGap: trivia, attachedComments: "" };
  }
  return {
    leadingGap: trivia.slice(0, firstCommentIdx),
    attachedComments: trivia.slice(firstCommentIdx),
  };
}

function extractDeclarationPropName(stmtBody: string): string | null {
  let i = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let colonIdx = -1;

  while (i < stmtBody.length) {
    const ch = stmtBody[i];
    if (ch === '"' || ch === "'") {
      i = skipCssQuotedString(stmtBody, i);
      continue;
    }
    if (ch === "/" && stmtBody[i + 1] === "*") {
      i = skipCssComment(stmtBody, i);
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === ":" && parenDepth === 0 && bracketDepth === 0) {
      colonIdx = i;
      break;
    }
    i += 1;
  }

  if (colonIdx <= 0) return null;
  const propCandidate = stripCssCommentsSimple(
    stmtBody.slice(0, colonIdx),
  ).trim();
  if (!VALID_CSS_PROP_RE.test(propCandidate)) return null;
  const rhs = stripCssCommentsSimple(stmtBody.slice(colonIdx + 1)).trim();
  if (rhs.length === 0 && !propCandidate.startsWith("--")) return null;
  return propCandidate;
}

interface ParsedCssDeclarationNode {
  readonly kind: "declaration";
  readonly fullStart: number;
  readonly fullEnd: number;
  readonly leadingGap: string;
  readonly attachedComments: string;
  readonly bodyWithSemi: string;
  readonly inlineTail: string;
  readonly sortKey: CssPropertySortKey;
  readonly originalIndex: number;
}

interface ParsedCssRawNode {
  readonly kind: "raw";
  readonly text: string;
}

type ParsedCssNode = ParsedCssDeclarationNode | ParsedCssRawNode;

function scanStatementEnd(
  css: string,
  bodyStart: number,
  limit: number,
): { kind: "semi" | "brace" | "eof"; index: number } {
  let i = bodyStart;
  let parenDepth = 0;
  let bracketDepth = 0;

  while (i < limit) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      i = Math.min(limit, skipCssQuotedString(css, i));
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i = Math.min(limit, skipCssComment(css, i));
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    else if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === ";") return { kind: "semi", index: i };
      if (ch === "{") return { kind: "brace", index: i };
    }
    i += 1;
  }
  return { kind: "eof", index: limit };
}

function advanceLeadingTrivia(
  css: string,
  start: number,
  limit: number,
): number {
  let i = start;
  while (i < limit) {
    const ch = css[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i = Math.min(limit, skipCssComment(css, i));
      continue;
    }
    break;
  }
  return i;
}

function deriveStandardGap(firstGap: string, secondGap: string): string {
  if (!firstGap.includes("\n") && !secondGap.includes("\n")) {
    return secondGap.length > 0 ? secondGap : " ";
  }
  const source = secondGap.includes("\n") ? secondGap : firstGap;
  const lastNl = source.lastIndexOf("\n");
  const indent = lastNl >= 0 ? source.slice(lastNl + 1) : "  ";
  return `\n${indent}`;
}

function formatDeclarationRun(
  css: string,
  run: readonly ParsedCssDeclarationNode[],
): string {
  if (run.length <= 1) {
    const single = run[0];
    return single ? css.slice(single.fullStart, single.fullEnd) : "";
  }

  let alreadySorted = true;
  for (let i = 1; i < run.length; i += 1) {
    const prev = run[i - 1];
    const curr = run[i];
    if (
      prev &&
      curr &&
      compareCssPropertySortKeys(prev.sortKey, curr.sortKey) > 0
    ) {
      alreadySorted = false;
      break;
    }
  }
  if (alreadySorted) {
    const first = run[0];
    const last = run[run.length - 1];
    if (!first || !last) return "";
    return css.slice(first.fullStart, last.fullEnd);
  }

  const sorted = [...run].sort((a, b) => {
    const cmp = compareCssPropertySortKeys(a.sortKey, b.sortKey);
    return cmp !== 0 ? cmp : a.originalIndex - b.originalIndex;
  });

  const firstGap = run[0]?.leadingGap ?? "";
  const betweenGap = deriveStandardGap(
    firstGap,
    run[1]?.leadingGap ?? firstGap,
  );

  return sorted
    .map((item, idx) => {
      const gap = idx === 0 ? firstGap : betweenGap;
      return `${gap}${item.attachedComments}${item.bodyWithSemi}${item.inlineTail}`;
    })
    .join("");
}

function parseBlockNodes(
  css: string,
  start: number,
  limit: number,
): ParsedCssNode[] {
  const nodes: ParsedCssNode[] = [];
  let cursor = start;
  let declCounter = 0;

  while (cursor < limit) {
    const triviaStart = cursor;
    const bodyStart = advanceLeadingTrivia(css, cursor, limit);
    if (bodyStart >= limit) {
      nodes.push({ kind: "raw", text: css.slice(triviaStart, limit) });
      break;
    }

    const hit = scanStatementEnd(css, bodyStart, limit);
    if (hit.kind === "brace") {
      const closeBrace = findMatchingBrace(css, hit.index, limit);
      if (closeBrace < 0) {
        nodes.push({ kind: "raw", text: css.slice(triviaStart, limit) });
        break;
      }
      const preamble = stripCssCommentsSimple(
        css.slice(bodyStart, hit.index),
      ).trim();
      // カスタムプロパティがブロック値を保持する `--foo: { ... };` 構文への配慮
      if (/^--[A-Za-z0-9_-]+\s*:$/.test(preamble)) {
        const afterBrace = scanStatementEnd(css, closeBrace + 1, limit);
        const stmtEnd =
          afterBrace.kind === "semi" ? afterBrace.index + 1 : closeBrace + 1;
        nodes.push({ kind: "raw", text: css.slice(triviaStart, stmtEnd) });
        cursor = stmtEnd;
        continue;
      }
      const innerSorted = SKIP_BLOCK_AT_RULE_RE.test(preamble)
        ? css.slice(hit.index + 1, closeBrace)
        : sortCssRange(css, hit.index + 1, closeBrace);
      nodes.push({
        kind: "raw",
        text: `${css.slice(triviaStart, hit.index + 1)}${innerSorted}}`,
      });
      cursor = closeBrace + 1;
      continue;
    }

    const hasSemi = hit.kind === "semi";
    let stmtBodyEnd = hit.index;
    if (!hasSemi) {
      while (stmtBodyEnd > bodyStart && /\s/.test(css[stmtBodyEnd - 1] ?? "")) {
        stmtBodyEnd -= 1;
      }
    }
    const rawBody = css.slice(bodyStart, stmtBodyEnd);
    const trimmedBody = rawBody.trim();
    const propName = trimmedBody.startsWith("@")
      ? null
      : extractDeclarationPropName(rawBody);

    if (!propName) {
      const rawEnd = hasSemi ? hit.index + 1 : hit.index;
      nodes.push({ kind: "raw", text: css.slice(triviaStart, rawEnd) });
      cursor = rawEnd;
      continue;
    }

    const afterDeclIdx = hasSemi ? hit.index + 1 : stmtBodyEnd;
    const fullEnd = hasSemi
      ? consumeSameLineTrailingTrivia(css, afterDeclIdx, limit)
      : afterDeclIdx;
    const { leadingGap, attachedComments } = splitLeadingTrivia(
      css.slice(triviaStart, bodyStart),
    );
    nodes.push({
      kind: "declaration",
      fullStart: triviaStart,
      fullEnd,
      leadingGap,
      attachedComments,
      bodyWithSemi: `${rawBody.trimEnd()};`,
      inlineTail: css.slice(afterDeclIdx, fullEnd),
      sortKey: computeCssPropertySortKey(propName),
      originalIndex: declCounter,
    });
    declCounter += 1;
    cursor = fullEnd;
  }

  return nodes;
}

function sortCssRange(css: string, start: number, limit: number): string {
  const nodes = parseBlockNodes(css, start, limit);
  const parts: string[] = [];
  let run: ParsedCssDeclarationNode[] = [];

  const flushRun = (): void => {
    if (run.length === 0) return;
    parts.push(formatDeclarationRun(css, run));
    run = [];
  };

  for (const node of nodes) {
    if (node.kind === "declaration") {
      run.push(node);
    } else {
      flushRun();
      parts.push(node.text);
    }
  }
  flushRun();
  return parts.join("");
}

/** CSS 文字列内のすべてのルールブロックでプロパティ宣言を論理グループ順に整列する */
export function sortCssDeclarations(css: string): string {
  if (!css.includes("{") || !css.includes(":")) return css;
  const hasCrlf = css.includes("\r\n");
  const normalized = hasCrlf ? css.replace(/\r\n/g, "\n") : css;
  const sorted = sortCssRange(normalized, 0, normalized.length);
  if (sorted === normalized) return css;
  return hasCrlf ? sorted.replace(/\n/g, "\r\n") : sorted;
}

function skipAstroFrontmatter(source: string): number {
  if (!source.startsWith("---")) return 0;
  const firstNl = source.indexOf("\n");
  if (firstNl < 0 || source.slice(3, firstNl).trim().length > 0) return 0;
  const closeMatch = /\n---[ \t]*(?:\r?\n|$)/.exec(source.slice(firstNl));
  if (!closeMatch || closeMatch.index === undefined) return 0;
  return firstNl + closeMatch.index + closeMatch[0].length;
}

function isHtmlTagBoundary(ch: string | undefined): boolean {
  return ch === undefined || ch === ">" || ch === "/" || /\s/.test(ch);
}

function findHtmlOpeningTagEnd(source: string, fromIdx: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = fromIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") return i;
  }
  return -1;
}

function skipJsQuotedString(
  source: string,
  quoteIdx: number,
  quote: '"' | "'",
): number {
  let i = quoteIdx + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote || ch === "\n") {
      return i + 1;
    }
    i += 1;
  }
  return source.length;
}

function skipJsTemplateLiteral(source: string, tickIdx: number): number {
  let i = tickIdx + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      return i + 1;
    }
    if (ch === "$" && source[i + 1] === "{") {
      i += 2;
      let braceDepth = 1;
      while (i < source.length && braceDepth > 0) {
        const jumped = skipJsTokenInScript(source, i);
        if (jumped !== null) {
          i = jumped;
          continue;
        }
        if (source[i] === "{") braceDepth += 1;
        else if (source[i] === "}") braceDepth -= 1;
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return source.length;
}

function skipJsTokenInScript(source: string, idx: number): number | null {
  const ch = source[idx];
  if (ch === '"' || ch === "'") {
    return skipJsQuotedString(source, idx, ch);
  }
  if (ch === "`") {
    return skipJsTemplateLiteral(source, idx);
  }
  if (ch === "/" && source[idx + 1] === "/") {
    const nl = source.indexOf("\n", idx + 2);
    return nl < 0 ? source.length : nl + 1;
  }
  if (ch === "/" && source[idx + 1] === "*") {
    const end = source.indexOf("*/", idx + 2);
    return end < 0 ? source.length : end + 2;
  }
  return null;
}

function findScriptClosingTagEnd(source: string, bodyStartIdx: number): number {
  let i = bodyStartIdx;
  while (i < source.length) {
    const jumped = skipJsTokenInScript(source, i);
    if (jumped !== null) {
      i = jumped;
      continue;
    }
    if (
      source[i] === "<" &&
      source.slice(i, i + 8).toLowerCase() === "</script" &&
      isHtmlTagBoundary(source[i + 8])
    ) {
      const gt = source.indexOf(">", i + 8);
      return gt < 0 ? source.length : gt + 1;
    }
    i += 1;
  }
  return source.length;
}

interface ConsumedMarkupStyleBlock {
  readonly nextCursor: number;
  readonly edit?: {
    readonly bodyStart: number;
    readonly bodyEnd: number;
    readonly sortedBody: string;
  };
}

function consumeMarkupStyleTag(
  source: string,
  ltIdx: number,
): ConsumedMarkupStyleBlock | null {
  const openEnd = findHtmlOpeningTagEnd(source, ltIdx + 6);
  if (openEnd < 0) return null;
  if (source[openEnd - 1] === "/") {
    return { nextCursor: openEnd + 1 };
  }
  const attrs = source.slice(ltIdx + 6, openEnd);
  const closeRe = /<\/style\s*>/gi;
  closeRe.lastIndex = openEnd + 1;
  const closeMatch = closeRe.exec(source);
  if (!closeMatch) return null;

  const nextCursor = closeMatch.index + closeMatch[0].length;
  if (PREPROCESSOR_STYLE_LANG_RE.test(attrs)) {
    return { nextCursor };
  }
  const bodyStart = openEnd + 1;
  const bodyEnd = closeMatch.index;
  const styleBody = source.slice(bodyStart, bodyEnd);
  const sortedBody = sortCssDeclarations(styleBody);
  if (sortedBody === styleBody) {
    return { nextCursor };
  }
  return {
    nextCursor,
    edit: { bodyStart, bodyEnd, sortedBody },
  };
}

/**
 * `.svelte` または `.astro` コンポーネント内の `<style>` ブロックのみ CSS 宣言を整列する
 *
 * `<script>` ブロック（文字列リテラル内の擬似 `</script><style>` を含む）・HTML コメント・Astro
 * フロントマター・SCSS/Less 等のプリプロセッサ指定ブロックは変更しない。
 */
export function sortMarkupStyleBlocks(
  source: string,
  options: { readonly isAstro?: boolean } = {},
): string {
  if (!/<style/i.test(source)) return source;

  let cursor = options.isAstro ? skipAstroFrontmatter(source) : 0;
  let changed = false;
  let lastIndex = 0;
  const chunks: string[] = [];

  while (cursor < source.length) {
    const ltIdx = source.indexOf("<", cursor);
    if (ltIdx < 0) break;

    if (source.startsWith("<!--", ltIdx)) {
      const commentEnd = source.indexOf("-->", ltIdx + 4);
      cursor = commentEnd < 0 ? source.length : commentEnd + 3;
      continue;
    }

    if (
      source.slice(ltIdx, ltIdx + 7).toLowerCase() === "<script" &&
      isHtmlTagBoundary(source[ltIdx + 7])
    ) {
      const openEnd = findHtmlOpeningTagEnd(source, ltIdx + 7);
      if (openEnd < 0) break;
      cursor =
        source[openEnd - 1] === "/"
          ? openEnd + 1
          : findScriptClosingTagEnd(source, openEnd + 1);
      continue;
    }

    if (
      source.slice(ltIdx, ltIdx + 6).toLowerCase() === "<style" &&
      isHtmlTagBoundary(source[ltIdx + 6])
    ) {
      const consumed = consumeMarkupStyleTag(source, ltIdx);
      if (!consumed) break;
      if (consumed.edit) {
        changed = true;
        chunks.push(source.slice(lastIndex, consumed.edit.bodyStart));
        chunks.push(consumed.edit.sortedBody);
        lastIndex = consumed.edit.bodyEnd;
      }
      cursor = consumed.nextCursor;
      continue;
    }

    cursor = ltIdx + 1;
  }

  if (!changed) return source;
  chunks.push(source.slice(lastIndex));
  return chunks.join("");
}

/** ファイルパス拡張子（`.css` / `.svelte` / `.astro`）に応じて CSS プロパティ宣言を整列する */
export function sortStyleFileContent(
  filePath: string,
  content: string,
): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".css")) {
    return sortCssDeclarations(content);
  }
  if (lower.endsWith(".svelte")) {
    return sortMarkupStyleBlocks(content, { isAstro: false });
  }
  if (lower.endsWith(".astro")) {
    return sortMarkupStyleBlocks(content, { isAstro: true });
  }
  return content;
}

function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function isIgnoredRelPath(
  relPath: string,
  ignorePaths: readonly string[],
): boolean {
  const norm = toPosixPath(relPath).replace(/^\.\//, "");
  return ignorePaths.some((prefix) => {
    const clean = toPosixPath(prefix).replace(/^\.\//, "").replace(/\/+$/, "");
    return clean.length > 0 && (norm === clean || norm.startsWith(`${clean}/`));
  });
}

function collectStyleTargetFiles(
  rootDir: string,
  currentDir: string,
  out: string[],
): void {
  if (!existsSync(currentDir) || !statSync(currentDir).isDirectory()) return;
  const entries = readdirSync(currentDir, { withFileTypes: true }).sort(
    (a, b) => compareAscii(a.name, b.name),
  );
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (
      isExcludedScanDir(entry.name) ||
      EXTRA_EXCLUDED_CSS_SORT_DIRS.has(entry.name)
    ) {
      continue;
    }
    const abs = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectStyleTargetFiles(rootDir, abs, out);
    } else if (entry.isFile() && /\.(?:css|svelte|astro)$/i.test(entry.name)) {
      out.push(toPosixPath(path.relative(rootDir, abs)));
    }
  }
}

/** リポジトリ内の `.css` / `.svelte` / `.astro` を走査して CSS 宣言順序を整列または検査する */
export function sortRepositoryCss(
  options: SortRepositoryCssOptions = {},
): SortRepositoryCssResult {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const checkOnly = options.check === true;
  const ignorePaths = options.ignorePaths ?? [];

  const targetFiles: string[] = [];
  collectStyleTargetFiles(rootDir, rootDir, targetFiles);

  const changedFiles: string[] = [];
  let scannedFiles = 0;

  for (const rel of targetFiles) {
    if (isIgnoredRelPath(rel, ignorePaths)) continue;
    scannedFiles += 1;
    const abs = path.join(rootDir, rel);
    const original = readFileSync(abs, "utf8");
    const sorted = sortStyleFileContent(rel, original);
    if (sorted !== original) {
      changedFiles.push(rel);
      if (!checkOnly) {
        writeFileSync(abs, sorted, "utf8");
      }
    }
  }

  return { scannedFiles, changedFiles };
}
