/**
 * README 安全変換のインライン解析・URL サニタイズ・見出しID生成ヘルパー
 *
 * 外部ランタイム依存および `Bun.` グローバルを持たず、Node.js / Bun の双方で動作する。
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

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
/** 制御文字判定用のステートレスパターン */
export const HAS_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_SCHEME_RE = /^(?:javascript|vbscript|data|file|blob):/i;
const MAX_INLINE_DEPTH = 8;

/** HTML 特殊文字をエスケープする */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function hasUnsafeRelativeSegment(rawPath: string): boolean {
  const pathOnly = rawPath.split(/[?#]/, 1)[0] ?? "";
  const segments = pathOnly.split("/");
  for (const seg of segments) {
    if (seg === "..") return true;
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return true;
    }
    if (
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      HAS_CONTROL_CHAR_RE.test(decoded)
    ) {
      return true;
    }
  }
  return false;
}

function normalizeImageBaseUrl(rawBase: string): string | null {
  const cleaned = rawBase.replace(CONTROL_CHARS_RE, "").trim();
  if (!cleaned) return "";
  if (cleaned.includes("\\") || cleaned.startsWith("//")) return null;

  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return null;
      }
      return cleaned.replace(/\/+$/, "");
    } catch {
      return null;
    }
  }

  if (cleaned.startsWith("/")) {
    if (hasUnsafeRelativeSegment(cleaned)) return null;
    return cleaned === "/" ? "/" : cleaned.replace(/\/+$/, "");
  }

  return null;
}

function decodeNumericHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d{1,7});?/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

function resolveWithImageBaseUrl(
  cleaned: string,
  rawBaseUrl: string,
): string | null {
  const base = normalizeImageBaseUrl(rawBaseUrl);
  if (base === null) return null;
  if (base.length === 0) return cleaned;
  if (cleaned.startsWith("/")) {
    return /^https?:\/\//i.test(base) ? `${base}${cleaned}` : cleaned;
  }
  const stripped = cleaned.replace(/^(?:\.\/)+/, "");
  if (!stripped) return null;
  return base === "/" ? `/${stripped}` : `${base}/${stripped}`;
}

function isAllowedHttpUrl(cleaned: string): boolean {
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/** README 内のリンク・画像 URL を厳格にサニタイズし、危険な URL は `null` を返す */
export function sanitizeReadmeUrl(
  rawUrl: string,
  options: SanitizeReadmeUrlOptions = {},
): string | null {
  const cleaned = rawUrl.replace(CONTROL_CHARS_RE, "").trim();
  if (!cleaned || cleaned.includes("\\")) return null;

  const compactLower = cleaned.replace(/\s+/g, "").toLowerCase();
  if (compactLower.startsWith("//") || FORBIDDEN_SCHEME_RE.test(compactLower)) {
    return null;
  }

  // 数値文字参照によるスキーム偽装（例: &#106;avascript: / &#x6a;avascript:）も遮断
  const decodedCompact = decodeNumericHtmlEntities(cleaned)
    .replace(CONTROL_CHARS_RE, "")
    .replace(/\s+/g, "")
    .toLowerCase();
  if (
    decodedCompact.startsWith("//") ||
    FORBIDDEN_SCHEME_RE.test(decodedCompact)
  ) {
    return null;
  }

  if (cleaned.startsWith("#")) {
    return cleaned;
  }

  if (/^https?:\/\//i.test(cleaned)) {
    return isAllowedHttpUrl(cleaned) ? cleaned : null;
  }

  // パス区切り・クエリ・ハッシュより前にコロンがある場合は未許可スキーム（エンティティ偽装含む）として遮断
  const firstDelimiter = cleaned.search(/[/?#]/);
  const head =
    firstDelimiter === -1 ? cleaned : cleaned.slice(0, firstDelimiter);
  if (head.includes(":")) return null;

  if (!(options.allowRelative ?? true) || hasUnsafeRelativeSegment(cleaned)) {
    return null;
  }

  if (options.imageBaseUrl !== undefined) {
    return resolveWithImageBaseUrl(cleaned, options.imageBaseUrl);
  }

  return cleaned;
}

function stripLineHtmlComments(
  line: string,
  initialInComment: boolean,
): { text: string; inComment: boolean } {
  let inComment = initialInComment;
  let result = "";
  let i = 0;

  while (i < line.length) {
    if (inComment) {
      const endIdx = line.indexOf("-->", i);
      if (endIdx === -1) {
        break;
      }
      inComment = false;
      i = endIdx + 3;
      continue;
    }

    // インラインコード内のコメント記法はそのまま残す
    if (line[i] === "`") {
      let tickEnd = i;
      while (tickEnd < line.length && line[tickEnd] === "`") {
        tickEnd++;
      }
      const ticks = line.slice(i, tickEnd);
      const closeTick = line.indexOf(ticks, tickEnd);
      if (closeTick !== -1) {
        result += line.slice(i, closeTick + ticks.length);
        i = closeTick + ticks.length;
        continue;
      }
      result += ticks;
      i = tickEnd;
      continue;
    }

    if (line.startsWith("<!--", i)) {
      const endIdx = line.indexOf("-->", i + 4);
      if (endIdx === -1) {
        inComment = true;
        break;
      }
      i = endIdx + 3;
      continue;
    }

    result += line[i] ?? "";
    i++;
  }

  return { text: result, inComment };
}

/** コードフェンス外の HTML コメント（`<!-- ... -->`）を安全に除去する */
export function stripHtmlCommentsOutsideFences(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let inFenceLen = 0;
  let inComment = false;

  for (const line of lines) {
    if (inFenceLen > 0) {
      out.push(line);
      const closeMatch = /^ {0,3}(`{3,})\s*$/.exec(line);
      if (closeMatch?.[1] && closeMatch[1].length >= inFenceLen) {
        inFenceLen = 0;
      }
      continue;
    }

    if (!inComment) {
      const openMatch = /^ {0,3}(`{3,})([^`]*)$/.exec(line);
      if (openMatch?.[1]) {
        inFenceLen = openMatch[1].length;
        out.push(line);
        continue;
      }
    }

    const stripped = stripLineHtmlComments(line, inComment);
    inComment = stripped.inComment;
    if (stripped.text.length === 0 && line.trim().length > 0) {
      continue;
    }
    out.push(stripped.text);
  }

  return out.join("\n");
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let tickEnd = i;
      while (tickEnd < text.length && text[tickEnd] === "`") tickEnd++;
      const ticks = text.slice(i, tickEnd);
      const closeTick = text.indexOf(ticks, tickEnd);
      if (closeTick !== -1) {
        i = closeTick + ticks.length;
        continue;
      }
      i = tickEnd;
      continue;
    }
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

interface ParsedLinkDestination {
  /** 抽出された URL 文字列 */
  url: string;
  /** 任意のリンクタイトル */
  title?: string;
  /** 閉じ括弧のインデックス */
  endIdx: number;
}

function scanBareLinkUrl(
  text: string,
  startIdx: number,
): { url: string; nextIdx: number } {
  let parenDepth = 0;
  let i = startIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) break;
      parenDepth--;
      i++;
      continue;
    }
    if (/\s/.test(ch ?? "")) break;
    i++;
  }
  return { url: text.slice(startIdx, i), nextIdx: i };
}

function scanQuotedLinkTitle(
  text: string,
  quoteIdx: number,
): { title: string; nextIdx: number } | null {
  const quote = text[quoteIdx];
  let i = quoteIdx + 1;
  const titleStart = i;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === "\\") i++;
    i++;
  }
  if (text[i] !== quote) return null;
  const title = text.slice(titleStart, i);
  i++;
  while (i < text.length && /\s/.test(text[i] ?? "")) i++;
  return { title, nextIdx: i };
}

function parseLinkDestination(
  text: string,
  openParenIdx: number,
): ParsedLinkDestination | null {
  if (text[openParenIdx] !== "(") return null;
  let i = openParenIdx + 1;
  while (i < text.length && /\s/.test(text[i] ?? "")) i++;

  let url = "";
  if (text[i] === "<") {
    const closeAngle = text.indexOf(">", i + 1);
    if (closeAngle === -1) return null;
    url = text.slice(i + 1, closeAngle);
    i = closeAngle + 1;
  } else {
    const bare = scanBareLinkUrl(text, i);
    url = bare.url;
    i = bare.nextIdx;
  }

  while (i < text.length && /\s/.test(text[i] ?? "")) i++;

  let title: string | undefined;
  if (text[i] === '"' || text[i] === "'") {
    const parsedTitle = scanQuotedLinkTitle(text, i);
    if (!parsedTitle) return null;
    title = parsedTitle.title;
    i = parsedTitle.nextIdx;
  }

  if (text[i] !== ")") return null;
  return { url, title, endIdx: i };
}

function findInlineClosingDelimiter(
  text: string,
  startIdx: number,
  delim: string,
): number {
  let i = startIdx;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      let tickEnd = i;
      while (tickEnd < text.length && text[tickEnd] === "`") tickEnd++;
      const ticks = text.slice(i, tickEnd);
      const closeTick = text.indexOf(ticks, tickEnd);
      if (closeTick !== -1) {
        i = closeTick + ticks.length;
        continue;
      }
      i = tickEnd;
      continue;
    }
    if (text.startsWith(delim, i)) {
      const prev = text[i - 1] ?? "";
      if (i > startIdx && !/\s/.test(prev)) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[0-9A-Za-z_]/.test(ch));
}

interface InlineTokenResult {
  html: string;
  nextIdx: number;
}

function renderInlineCodeSpan(
  text: string,
  startIdx: number,
): InlineTokenResult {
  let tickEnd = startIdx;
  while (tickEnd < text.length && text[tickEnd] === "`") tickEnd++;
  const ticks = text.slice(startIdx, tickEnd);
  let searchFrom = tickEnd;
  let closeIdx = -1;
  while (searchFrom < text.length) {
    const candidate = text.indexOf(ticks, searchFrom);
    if (candidate === -1) break;
    const beforeOk = candidate === 0 || text[candidate - 1] !== "`";
    const afterOk =
      candidate + ticks.length >= text.length ||
      text[candidate + ticks.length] !== "`";
    if (beforeOk && afterOk) {
      closeIdx = candidate;
      break;
    }
    searchFrom = candidate + 1;
  }
  if (closeIdx === -1) {
    return { html: escapeHtml(ticks), nextIdx: tickEnd };
  }
  let code = text.slice(tickEnd, closeIdx);
  if (
    code.length >= 2 &&
    code.startsWith(" ") &&
    code.endsWith(" ") &&
    code.trim().length > 0
  ) {
    code = code.slice(1, -1);
  }
  return {
    html: `<code>${escapeHtml(code)}</code>`,
    nextIdx: closeIdx + ticks.length,
  };
}

function tryRenderInlineImage(
  text: string,
  startIdx: number,
  options: RenderReadmeOptions,
): InlineTokenResult | null {
  if (text[startIdx] !== "!" || text[startIdx + 1] !== "[") return null;
  const closeBracket = findMatchingBracket(text, startIdx + 1);
  if (closeBracket === -1 || text[closeBracket + 1] !== "(") return null;
  const dest = parseLinkDestination(text, closeBracket + 1);
  if (!dest) return null;

  const alt = text.slice(startIdx + 2, closeBracket);
  const safeSrc = sanitizeReadmeUrl(dest.url, {
    allowRelative: true,
    imageBaseUrl: options.imageBaseUrl,
  });
  if (safeSrc === null) {
    return {
      html: `<span class="readme-blocked-image">${escapeHtml(alt)}</span>`,
      nextIdx: dest.endIdx + 1,
    };
  }
  const titleAttr = dest.title ? ` title="${escapeHtml(dest.title)}"` : "";
  return {
    html: `<img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(alt)}" loading="lazy"${titleAttr} />`,
    nextIdx: dest.endIdx + 1,
  };
}

function tryRenderInlineLink(
  text: string,
  startIdx: number,
  options: RenderReadmeOptions,
  depth: number,
): InlineTokenResult | null {
  if (text[startIdx] === "[") {
    const closeBracket = findMatchingBracket(text, startIdx);
    if (closeBracket === -1 || text[closeBracket + 1] !== "(") return null;
    const dest = parseLinkDestination(text, closeBracket + 1);
    if (!dest) return null;

    const label = text.slice(startIdx + 1, closeBracket);
    const renderedLabel = renderInline(label, options, depth + 1);
    const safeHref = sanitizeReadmeUrl(dest.url, {
      allowRelative: true,
      ...(options.linkBaseUrl !== undefined
        ? { imageBaseUrl: options.linkBaseUrl }
        : {}),
    });
    if (safeHref === null) {
      return {
        html: `<span class="readme-blocked-link">${renderedLabel}</span>`,
        nextIdx: dest.endIdx + 1,
      };
    }
    const isExternal = /^https?:\/\//i.test(safeHref);
    const relAttrs = isExternal
      ? ' target="_blank" rel="noopener noreferrer"'
      : "";
    const titleAttr = dest.title ? ` title="${escapeHtml(dest.title)}"` : "";
    return {
      html: `<a href="${escapeHtml(safeHref)}"${relAttrs}${titleAttr}>${renderedLabel}</a>`,
      nextIdx: dest.endIdx + 1,
    };
  }

  if (text[startIdx] === "<") {
    const closeAngle = text.indexOf(">", startIdx + 1);
    if (closeAngle === -1) return null;
    const candidate = text.slice(startIdx + 1, closeAngle);
    if (!/^https?:\/\/[^\s<>]+$/i.test(candidate)) return null;
    const safeHref = sanitizeReadmeUrl(candidate, { allowRelative: false });
    if (!safeHref) return null;
    return {
      html: `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeHref)}</a>`,
      nextIdx: closeAngle + 1,
    };
  }

  return null;
}

function tryRenderSymmetricDelim(params: {
  text: string;
  startIdx: number;
  delim: string;
  openTag: string;
  closeTag: string;
  requireWordBoundary: boolean;
  options: RenderReadmeOptions;
  depth: number;
}): InlineTokenResult | null {
  const {
    text,
    startIdx,
    delim,
    openTag,
    closeTag,
    requireWordBoundary,
    options,
    depth,
  } = params;
  const len = delim.length;
  if (!text.startsWith(delim, startIdx)) return null;
  if (requireWordBoundary && isWordChar(text[startIdx - 1])) return null;
  if (/\s/.test(text[startIdx + len] ?? "")) return null;

  const closeIdx = findInlineClosingDelimiter(text, startIdx + len, delim);
  if (closeIdx === -1) return null;
  if (requireWordBoundary && isWordChar(text[closeIdx + len])) return null;

  const inner = renderInline(
    text.slice(startIdx + len, closeIdx),
    options,
    depth + 1,
  );
  return {
    html: `${openTag}${inner}${closeTag}`,
    nextIdx: closeIdx + len,
  };
}

function tryRenderInlineDecoration(
  text: string,
  startIdx: number,
  options: RenderReadmeOptions,
  depth: number,
): InlineTokenResult | null {
  const multiCandidates: ReadonlyArray<{
    delim: string;
    openTag: string;
    closeTag: string;
    requireWordBoundary: boolean;
  }> = [
    {
      delim: "~~",
      openTag: "<del>",
      closeTag: "</del>",
      requireWordBoundary: false,
    },
    {
      delim: "***",
      openTag: "<strong><em>",
      closeTag: "</em></strong>",
      requireWordBoundary: false,
    },
    {
      delim: "**",
      openTag: "<strong>",
      closeTag: "</strong>",
      requireWordBoundary: false,
    },
    {
      delim: "__",
      openTag: "<strong>",
      closeTag: "</strong>",
      requireWordBoundary: true,
    },
  ];

  for (const spec of multiCandidates) {
    const matched = tryRenderSymmetricDelim({
      text,
      startIdx,
      ...spec,
      options,
      depth,
    });
    if (matched) return matched;
  }

  const ch = text[startIdx] ?? "";
  if ((ch === "*" || ch === "_") && text[startIdx + 1] !== ch) {
    return tryRenderSymmetricDelim({
      text,
      startIdx,
      delim: ch,
      openTag: "<em>",
      closeTag: "</em>",
      requireWordBoundary: ch === "_",
      options,
      depth,
    });
  }

  return null;
}

/** Markdown インライン記法を安全な HTML 文字列へ変換する */
export function renderInline(
  text: string,
  options: RenderReadmeOptions,
  depth = 0,
): string {
  if (depth > MAX_INLINE_DEPTH) {
    return escapeHtml(text);
  }

  let out = "";
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1] ?? "";
      if (/^[\\`*_{}[\]()#+\-.!~|<>]$/.test(next)) {
        out += escapeHtml(next);
        i += 2;
        continue;
      }
    }

    if (ch === "`") {
      const codeRes = renderInlineCodeSpan(text, i);
      out += codeRes.html;
      i = codeRes.nextIdx;
      continue;
    }

    const imgRes = tryRenderInlineImage(text, i, options);
    if (imgRes) {
      out += imgRes.html;
      i = imgRes.nextIdx;
      continue;
    }

    const linkRes = tryRenderInlineLink(text, i, options, depth);
    if (linkRes) {
      out += linkRes.html;
      i = linkRes.nextIdx;
      continue;
    }

    const decRes = tryRenderInlineDecoration(text, i, options, depth);
    if (decRes) {
      out += decRes.html;
      i = decRes.nextIdx;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

/** Markdown インライン文字列からプレーンテキストを抽出する */
export function extractPlainText(markdownInline: string): string {
  return markdownInline
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`+([^`]+)`+/g, "$1")
    .replace(/(\*\*\*|\*\*|\*|___|__|_|~~)/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function slugifyHeading(plainText: string): string {
  const slug = plainText
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "section";
}

/** 重複しない見出しアンカー ID を割り当てる */
export function allocateHeadingId(
  plainText: string,
  usedIds: Set<string>,
): string {
  const base = slugifyHeading(plainText);
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  let suffix = 2;
  while (usedIds.has(`${base}-${suffix}`)) {
    suffix++;
  }
  const unique = `${base}-${suffix}`;
  usedIds.add(unique);
  return unique;
}
