/**
 * ルート `README.md` の安全 HTML 変換・目次抽出ヘルパー (`@ankred/toolkit-dev/readme`)
 *
 * 外部ランタイム依存を持たず、Node.js / Bun の双方でそのまま動作する。
 * 生 HTML タグや危険な URL スキームを確実に無害化し、アプリ内ヘルプ／ガイド表示用の
 * HTML 断片と目次（TOC）配列を生成する。
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type {
  LoadAppReadmeOptions,
  ReadmeTocItem,
  RenderedReadmeResult,
  RenderReadmeOptions,
  SanitizeReadmeUrlOptions,
} from "./readmeInline.ts";
import {
  allocateHeadingId,
  CONTROL_CHARS_RE,
  escapeHtml,
  extractPlainText,
  renderInline,
  sanitizeReadmeUrl,
  stripHtmlCommentsOutsideFences,
} from "./readmeInline.ts";

export { sanitizeReadmeUrl };
export type {
  LoadAppReadmeOptions,
  ReadmeTocItem,
  RenderedReadmeResult,
  RenderReadmeOptions,
  SanitizeReadmeUrlOptions,
};

const SAFE_LANG_RE = /^[a-zA-Z0-9_+-]+$/;
const ALERT_HEADER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
const MAX_BLOCK_DEPTH = 8;

type TableAlignment = "left" | "center" | "right" | null;

interface ListItemMatch {
  /** リスト項目の正規化インデント幅 */
  indent: number;
  /** 順序付きリストかどうか */
  ordered: boolean;
  /** マーカー除去後の項目本文 */
  body: string;
}

interface RenderBlocksContext {
  /** 変換オプション */
  options: RenderReadmeOptions;
  /** 収集済み目次リスト */
  toc: ReadmeTocItem[];
  /** 重複回避用の使用済み見出し ID 集合 */
  usedIds: Set<string>;
  /** このブロック階層で目次を収集するか */
  collectToc: boolean;
  /** 抽出された先頭 H1 タイトル */
  title: string;
  /** 現在のブロック再帰深さ */
  depth: number;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = "";
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 2;
      continue;
    }
    if (ch === "`") {
      let tickEnd = i;
      while (tickEnd < trimmed.length && trimmed[tickEnd] === "`") tickEnd++;
      const ticks = trimmed.slice(i, tickEnd);
      const closeTick = trimmed.indexOf(ticks, tickEnd);
      if (closeTick !== -1) {
        current += trimmed
          .slice(i, closeTick + ticks.length)
          .replace(/\\\|/g, "|");
        i = closeTick + ticks.length;
        continue;
      }
      current += ticks;
      i = tickEnd;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableDelimiterRow(line: string): TableAlignment[] | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;

  const alignments: TableAlignment[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) {
      alignments.push("center");
    } else if (right) {
      alignments.push("right");
    } else if (left) {
      alignments.push("left");
    } else {
      alignments.push(null);
    }
  }
  return alignments;
}

function matchListItem(line: string): ListItemMatch | null {
  const ulMatch = /^(\s*)[-*+]\s+(.*)$/.exec(line);
  if (ulMatch?.[1] !== undefined && ulMatch[2] !== undefined) {
    return {
      indent: ulMatch[1].replace(/\t/g, "  ").length,
      ordered: false,
      body: ulMatch[2],
    };
  }
  const olMatch = /^(\s*)\d+\.\s+(.*)$/.exec(line);
  if (olMatch?.[1] !== undefined && olMatch[2] !== undefined) {
    return {
      indent: olMatch[1].replace(/\t/g, "  ").length,
      ordered: true,
      body: olMatch[2],
    };
  }
  return null;
}

function isHorizontalRule(line: string): boolean {
  return /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line);
}

function isBlockStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (!line.trim()) return true;
  if (/^ {0,3}`{3,}[^`]*$/.test(line)) return true;
  if (/^ {0,3}#{1,6}\s+/.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^ {0,3}>\s?/.test(line)) return true;
  if (matchListItem(line) !== null) return true;
  if (
    index + 1 < lines.length &&
    line.includes("|") &&
    parseTableDelimiterRow(lines[index + 1] ?? "") !== null
  ) {
    return true;
  }
  return false;
}

function formatReadmeListItemHtml(
  body: string,
  options: RenderReadmeOptions,
): string {
  const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(body);
  if (taskMatch?.[1] !== undefined && taskMatch[2] !== undefined) {
    const checkedAttr = taskMatch[1].toLowerCase() === "x" ? " checked" : "";
    return `<li class="task-list-item"><input type="checkbox" disabled${checkedAttr} /> ${renderInline(taskMatch[2], options)}</li>`;
  }
  return `<li>${renderInline(body, options)}</li>`;
}

function appendNestedListToItems(items: string[], nestedHtml: string): void {
  const lastIdx = items.length - 1;
  if (lastIdx >= 0 && items[lastIdx]) {
    items[lastIdx] = items[lastIdx].replace(
      /<\/li>$/,
      `\n${nestedHtml}\n</li>`,
    );
    return;
  }
  items.push(`<li>${nestedHtml}</li>`);
}

function renderListBlock(
  lines: readonly string[],
  startIdx: number,
  ctx: RenderBlocksContext,
): { html: string; nextIdx: number } {
  const first = matchListItem(lines[startIdx] ?? "");
  if (!first) return { html: "", nextIdx: startIdx };

  const baseIndent = first.indent;
  const tag = first.ordered ? "ol" : "ul";
  const items: string[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      const nextMatch = lines[i + 1] ? matchListItem(lines[i + 1] ?? "") : null;
      if (
        nextMatch &&
        nextMatch.indent === baseIndent &&
        nextMatch.ordered === first.ordered
      ) {
        i++;
        continue;
      }
      break;
    }

    const itemMatch = matchListItem(line);
    if (
      !itemMatch ||
      itemMatch.indent < baseIndent ||
      (itemMatch.indent === baseIndent && itemMatch.ordered !== first.ordered)
    ) {
      break;
    }

    if (itemMatch.indent > baseIndent) {
      const nested = renderListBlock(lines, i, ctx);
      appendNestedListToItems(items, nested.html);
      i = nested.nextIdx;
      continue;
    }

    items.push(formatReadmeListItemHtml(itemMatch.body, ctx.options));
    i++;
  }

  return {
    html: `<${tag}>\n${items.join("\n")}\n</${tag}>`,
    nextIdx: i,
  };
}

function renderQuoteOrAlertBlock(
  lines: readonly string[],
  startIdx: number,
  ctx: RenderBlocksContext,
): { html: string; nextIdx: number } {
  const quoteLines: string[] = [];
  let i = startIdx;
  while (i < lines.length) {
    const cur = lines[i] ?? "";
    const qm = /^ {0,3}>\s?(.*)$/.exec(cur);
    if (!qm) break;
    quoteLines.push(qm[1] ?? "");
    i++;
  }

  const firstQuoteLine = (quoteLines[0] ?? "").trim();
  const alertMatch = ALERT_HEADER_RE.exec(firstQuoteLine);
  if (alertMatch?.[1]) {
    const alertType = alertMatch[1].toUpperCase();
    const alertClass = alertType.toLowerCase();
    const bodyHtml = renderBlocks(quoteLines.slice(1), {
      ...ctx,
      collectToc: false,
      depth: ctx.depth + 1,
    });
    return {
      html: `<div class="markdown-alert markdown-alert-${alertClass}" data-alert="${alertType}">\n<p class="markdown-alert-title">${alertType}</p>${bodyHtml ? `\n${bodyHtml}` : ""}\n</div>`,
      nextIdx: i,
    };
  }

  const innerHtml = renderBlocks(quoteLines, {
    ...ctx,
    collectToc: false,
    depth: ctx.depth + 1,
  });
  return {
    html: `<blockquote>\n${innerHtml}\n</blockquote>`,
    nextIdx: i,
  };
}

function renderTableBlock(
  lines: readonly string[],
  startIdx: number,
  alignments: readonly TableAlignment[],
  ctx: RenderBlocksContext,
): { html: string; nextIdx: number } {
  const headerCells = splitTableRow(lines[startIdx] ?? "");
  const colCount = Math.max(headerCells.length, alignments.length);
  const renderCell = (
    tag: "th" | "td",
    content: string,
    colIdx: number,
  ): string => {
    const align = alignments[colIdx] ?? null;
    const styleAttr = align ? ` style="text-align:${align}"` : "";
    return `<${tag}${styleAttr}>${renderInline(content, ctx.options)}</${tag}>`;
  };

  const headerHtml = Array.from({ length: colCount }, (_, idx) =>
    renderCell("th", headerCells[idx] ?? "", idx),
  ).join("");

  let i = startIdx + 2;
  const bodyRows: string[] = [];
  while (i < lines.length) {
    const rowLine = lines[i] ?? "";
    if (!rowLine.trim() || !rowLine.includes("|")) break;
    const rowCells = splitTableRow(rowLine);
    const rowHtml = Array.from({ length: colCount }, (_, idx) =>
      renderCell("td", rowCells[idx] ?? "", idx),
    ).join("");
    bodyRows.push(`<tr>${rowHtml}</tr>`);
    i++;
  }

  const tbodyHtml =
    bodyRows.length > 0 ? `\n<tbody>\n${bodyRows.join("\n")}\n</tbody>` : "";
  return {
    html: `<table>\n<thead>\n<tr>${headerHtml}</tr>\n</thead>${tbodyHtml}\n</table>`,
    nextIdx: i,
  };
}

function renderFenceCodeBlock(
  lines: readonly string[],
  startIdx: number,
  fenceLen: number,
  rawMeta: string,
): { html: string; nextIdx: number } {
  const rawLang = rawMeta.trim().split(/\s+/)[0] ?? "";
  const langClass = SAFE_LANG_RE.test(rawLang)
    ? ` class="language-${escapeHtml(rawLang)}"`
    : "";
  const codeLines: string[] = [];
  let i = startIdx + 1;
  while (i < lines.length) {
    const cur = lines[i] ?? "";
    const fenceClose = /^ {0,3}(`{3,})\s*$/.exec(cur);
    if (fenceClose?.[1] && fenceClose[1].length >= fenceLen) {
      i++;
      break;
    }
    codeLines.push(cur);
    i++;
  }
  return {
    html: `<pre><code${langClass}>${escapeHtml(codeLines.join("\n"))}</code></pre>`,
    nextIdx: i,
  };
}

function renderHeadingBlock(
  level: number,
  rawText: string,
  ctx: RenderBlocksContext,
): string {
  const plainText = extractPlainText(rawText);
  const id = allocateHeadingId(plainText, ctx.usedIds);
  if (ctx.collectToc && level <= 4) {
    ctx.toc.push({
      level: level as 1 | 2 | 3 | 4,
      id,
      text: plainText,
    });
  }
  if (!ctx.title && level === 1) {
    ctx.title = plainText;
  }
  return `<h${level} id="${escapeHtml(id)}">${renderInline(rawText, ctx.options)}</h${level}>`;
}

function renderParagraphBlock(
  lines: readonly string[],
  startIdx: number,
  options: RenderReadmeOptions,
): { html: string; nextIdx: number } {
  const paraLines: string[] = [];
  let i = startIdx;
  while (i < lines.length) {
    const cur = lines[i] ?? "";
    if (!cur.trim()) break;
    if (paraLines.length > 0 && isBlockStart(lines, i)) break;
    paraLines.push(cur);
    i++;
  }
  const paraHtml = paraLines
    .map((pl, idx) => {
      const isLast = idx === paraLines.length - 1;
      const hasHardBreak = /(?: {2,}|\\)$/.test(pl);
      const content = hasHardBreak ? pl.replace(/(?: {2,}|\\)$/, "") : pl;
      const rendered = renderInline(content.trim(), options);
      if (isLast) return rendered;
      return hasHardBreak ? `${rendered}<br />` : `${rendered}\n`;
    })
    .join("");
  return { html: `<p>${paraHtml}</p>`, nextIdx: i };
}

function renderBlocks(
  lines: readonly string[],
  ctx: RenderBlocksContext,
): string {
  if (ctx.depth > MAX_BLOCK_DEPTH) {
    return `<p>${escapeHtml(lines.join("\n"))}</p>`;
  }

  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i++;
      continue;
    }

    // 1. 可変長バッククォートコードブロック
    const fenceOpen = /^ {0,3}(`{3,})([^`]*)$/.exec(line);
    if (fenceOpen?.[1]) {
      const renderedFence = renderFenceCodeBlock(
        lines,
        i,
        fenceOpen[1].length,
        fenceOpen[2] ?? "",
      );
      blocks.push(renderedFence.html);
      i = renderedFence.nextIdx;
      continue;
    }

    // 2. 見出し (# 〜 ######)
    const headingMatch = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (headingMatch?.[1] && headingMatch[2] !== undefined) {
      blocks.push(
        renderHeadingBlock(headingMatch[1].length, headingMatch[2].trim(), ctx),
      );
      i++;
      continue;
    }

    // 3. 水平線
    if (isHorizontalRule(line)) {
      blocks.push("<hr />");
      i++;
      continue;
    }

    // 4. GitHub Alerts & 通常 Blockquote
    if (/^ {0,3}>\s?/.test(line)) {
      const renderedQuote = renderQuoteOrAlertBlock(lines, i, ctx);
      blocks.push(renderedQuote.html);
      i = renderedQuote.nextIdx;
      continue;
    }

    // 5. GFM テーブル
    if (i + 1 < lines.length && line.includes("|")) {
      const alignments = parseTableDelimiterRow(lines[i + 1] ?? "");
      if (alignments) {
        const renderedTable = renderTableBlock(lines, i, alignments, ctx);
        blocks.push(renderedTable.html);
        i = renderedTable.nextIdx;
        continue;
      }
    }

    // 6. リスト（順序なし・順序付き・チェックボックス）
    if (matchListItem(line) !== null) {
      const rendered = renderListBlock(lines, i, ctx);
      if (rendered.html) {
        blocks.push(rendered.html);
      }
      i = rendered.nextIdx;
      continue;
    }

    // 7. 段落
    const renderedPara = renderParagraphBlock(lines, i, ctx.options);
    blocks.push(renderedPara.html);
    i = renderedPara.nextIdx;
  }

  return blocks.join("\n");
}

/**
 * Markdown 文字列を XSS 遮断付きの安全な HTML 断片と目次（TOC）へ変換する
 */
export function renderSafeReadmeMarkdown(
  markdown: string,
  options: RenderReadmeOptions = {},
): RenderedReadmeResult {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const withoutComments = stripHtmlCommentsOutsideFences(normalized);
  const lines = withoutComments.split("\n");

  const ctx: RenderBlocksContext = {
    options,
    toc: [],
    usedIds: new Set<string>(),
    collectToc: true,
    title: "",
    depth: 0,
  };

  const html = renderBlocks(lines, ctx);
  const title = ctx.title || ctx.toc[0]?.text || "";

  return {
    title,
    html,
    toc: ctx.toc,
  };
}

function resolveSafeReadmeFile(cwd: string, readmeFile: string): string {
  const trimmed = readmeFile.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) {
    CONTROL_CHARS_RE.lastIndex = 0;
    throw new Error(`不正な README ファイルパスです: ${readmeFile}`);
  }
  CONTROL_CHARS_RE.lastIndex = 0;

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
  });
}
