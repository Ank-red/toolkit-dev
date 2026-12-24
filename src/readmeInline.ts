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

/** 制御文字検出パターン */
export const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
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
      CONTROL_CHARS_RE.test(decoded)
    ) {
      CONTROL_CHARS_RE.lastIndex = 0;
      return true;
    }
    CONTROL_CHARS_RE.lastIndex = 0;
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

/**
 * README 内のリンク・画像 URL を厳格にサニタイズし、危険な URL は `null` を返す
 */
export function sanitizeReadmeUrl(
  rawUrl: string,
  options: SanitizeReadmeUrlOptions = {},
): string | null {
  const cleaned = rawUrl.replace(CONTROL_CHARS_RE, "").trim();
  if (!cleaned) return null;
  if (cleaned.includes("\\")) return null;

  const compactLower = cleaned.replace(/\s+/g, "").toLowerCase();
  if (compactLower.startsWith("//")) return null;
  if (FORBIDDEN_SCHEME_RE.test(compactLower)) return null;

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
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return null;
      }
      return cleaned;
    } catch {
      return null;
    }
  }

  // パス区切り・クエリ・ハッシュより前にコロンがある場合は未許可スキーム（エンティティ偽装含む）として遮断
  const firstDelimiter = cleaned.search(/[/?#]/);
  const head =
    firstDelimiter === -1 ? cleaned : cleaned.slice(0, firstDelimiter);
  if (head.includes(":")) return null;

  const allowRelative = options.allowRelative ?? true;
  if (!allowRelative) return null;
  if (hasUnsafeRelativeSegment(cleaned)) return null;

  if (options.imageBaseUrl !== undefined) {
    const base = normalizeImageBaseUrl(options.imageBaseUrl);
    if (base === null) return null;
    if (base.length > 0) {
      if (cleaned.startsWith("/")) {
        if (/^https?:\/\//i.test(base)) {
          return `${base}${cleaned}`;
        }
        return cleaned;
      }
      const stripped = cleaned.replace(/^(?:\.\/)+/, "");
      if (!stripped) return null;
      if (base === "/") return `/${stripped}`;
      return `${base}/${stripped}`;
    }
  }

  return cleaned;
}

/**
 * コードフェンス外の HTML コメント（`<!-- ... -->`）を安全に除去する
 */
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

    let result = "";
    let i = 0;
    while (i < line.length) {
      if (inComment) {
        const endIdx = line.indexOf("-->", i);
        if (endIdx === -1) {
          i = line.length;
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

    if (result.length === 0 && line.trim().length > 0) {
      continue;
    }
    out.push(result);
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
    let parenDepth = 0;
    const urlStart = i;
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
    url = text.slice(urlStart, i);
  }

  while (i < text.length && /\s/.test(text[i] ?? "")) i++;

  let title: string | undefined;
  if (text[i] === '"' || text[i] === "'") {
    const quote = text[i];
    i++;
    const titleStart = i;
    while (i < text.length && text[i] !== quote) {
      if (text[i] === "\\") i++;
      i++;
    }
    if (text[i] !== quote) return null;
    title = text.slice(titleStart, i);
    i++;
    while (i < text.length && /\s/.test(text[i] ?? "")) i++;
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

    // バックスラッシュエスケープ
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1] ?? "";
      if (/^[\\`*_{}[\]()#+\-.!~|<>]$/.test(next)) {
        out += escapeHtml(next);
        i += 2;
        continue;
      }
    }

    // インラインコード（可変長バッククォート）
    if (ch === "`") {
      let tickEnd = i;
      while (tickEnd < text.length && text[tickEnd] === "`") tickEnd++;
      const ticks = text.slice(i, tickEnd);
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
      if (closeIdx !== -1) {
        let code = text.slice(tickEnd, closeIdx);
        if (
          code.length >= 2 &&
          code.startsWith(" ") &&
          code.endsWith(" ") &&
          code.trim().length > 0
        ) {
          code = code.slice(1, -1);
        }
        out += `<code>${escapeHtml(code)}</code>`;
        i = closeIdx + ticks.length;
        continue;
      }
      out += escapeHtml(ticks);
      i = tickEnd;
      continue;
    }

    // 画像 ![alt](url "title")
    if (ch === "!" && text[i + 1] === "[") {
      const closeBracket = findMatchingBracket(text, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const dest = parseLinkDestination(text, closeBracket + 1);
        if (dest) {
          const alt = text.slice(i + 2, closeBracket);
          const safeSrc = sanitizeReadmeUrl(dest.url, {
            allowRelative: true,
            imageBaseUrl: options.imageBaseUrl,
          });
          if (safeSrc === null) {
            out += `<span class="readme-blocked-image">${escapeHtml(alt)}</span>`;
          } else {
            const titleAttr = dest.title
              ? ` title="${escapeHtml(dest.title)}"`
              : "";
            out += `<img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(alt)}" loading="lazy"${titleAttr} />`;
          }
          i = dest.endIdx + 1;
          continue;
        }
      }
    }

    // リンク [label](url "title")
    if (ch === "[") {
      const closeBracket = findMatchingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const dest = parseLinkDestination(text, closeBracket + 1);
        if (dest) {
          const label = text.slice(i + 1, closeBracket);
          const renderedLabel = renderInline(label, options, depth + 1);
          const safeHref = sanitizeReadmeUrl(dest.url, {
            allowRelative: true,
            ...(options.linkBaseUrl !== undefined
              ? { imageBaseUrl: options.linkBaseUrl }
              : {}),
          });
          if (safeHref === null) {
            out += `<span class="readme-blocked-link">${renderedLabel}</span>`;
          } else {
            const isExternal = /^https?:\/\//i.test(safeHref);
            const relAttrs = isExternal
              ? ' target="_blank" rel="noopener noreferrer"'
              : "";
            const titleAttr = dest.title
              ? ` title="${escapeHtml(dest.title)}"`
              : "";
            out += `<a href="${escapeHtml(safeHref)}"${relAttrs}${titleAttr}>${renderedLabel}</a>`;
          }
          i = dest.endIdx + 1;
          continue;
        }
      }
    }

    // 自動リンク <https://...> / <http://...> のみ許可
    if (ch === "<") {
      const closeAngle = text.indexOf(">", i + 1);
      if (closeAngle !== -1) {
        const candidate = text.slice(i + 1, closeAngle);
        if (/^https?:\/\/[^\s<>]+$/i.test(candidate)) {
          const safeHref = sanitizeReadmeUrl(candidate, {
            allowRelative: false,
          });
          if (safeHref) {
            out += `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeHref)}</a>`;
            i = closeAngle + 1;
            continue;
          }
        }
      }
    }

    // 打消線 ~~text~~
    if (text.startsWith("~~", i) && !/\s/.test(text[i + 2] ?? "")) {
      const closeIdx = findInlineClosingDelimiter(text, i + 2, "~~");
      if (closeIdx !== -1) {
        out += `<del>${renderInline(text.slice(i + 2, closeIdx), options, depth + 1)}</del>`;
        i = closeIdx + 2;
        continue;
      }
    }

    // 太字＋斜体 ***text***
    if (text.startsWith("***", i) && !/\s/.test(text[i + 3] ?? "")) {
      const closeIdx = findInlineClosingDelimiter(text, i + 3, "***");
      if (closeIdx !== -1) {
        out += `<strong><em>${renderInline(text.slice(i + 3, closeIdx), options, depth + 1)}</em></strong>`;
        i = closeIdx + 3;
        continue;
      }
    }

    // 太字 **text** または __text__
    if (
      (text.startsWith("**", i) ||
        (text.startsWith("__", i) && !isWordChar(text[i - 1]))) &&
      !/\s/.test(text[i + 2] ?? "")
    ) {
      const delim = text.slice(i, i + 2);
      const closeIdx = findInlineClosingDelimiter(text, i + 2, delim);
      if (
        closeIdx !== -1 &&
        (delim === "**" || !isWordChar(text[closeIdx + 2]))
      ) {
        out += `<strong>${renderInline(text.slice(i + 2, closeIdx), options, depth + 1)}</strong>`;
        i = closeIdx + 2;
        continue;
      }
    }

    // 斜体 *text* または _text_
    if (
      (ch === "*" || (ch === "_" && !isWordChar(text[i - 1]))) &&
      text[i + 1] !== ch &&
      !/\s/.test(text[i + 1] ?? "")
    ) {
      const closeIdx = findInlineClosingDelimiter(text, i + 1, ch);
      if (closeIdx !== -1 && (ch === "*" || !isWordChar(text[closeIdx + 1]))) {
        out += `<em>${renderInline(text.slice(i + 1, closeIdx), options, depth + 1)}</em>`;
        i = closeIdx + 1;
        continue;
      }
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
