// src/readme.ts
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

// src/readmeInline.ts
var CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
var FORBIDDEN_SCHEME_RE = /^(?:javascript|vbscript|data|file|blob):/i;
var MAX_INLINE_DEPTH = 8;
function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function hasUnsafeRelativeSegment(rawPath) {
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
function normalizeImageBaseUrl(rawBase) {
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
function decodeNumericHtmlEntities(text) {
  return text
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code <= 1114111
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d{1,7});?/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code <= 1114111
        ? String.fromCodePoint(code)
        : "";
    });
}
function sanitizeReadmeUrl(rawUrl, options = {}) {
  const cleaned = rawUrl.replace(CONTROL_CHARS_RE, "").trim();
  if (!cleaned) return null;
  if (cleaned.includes("\\")) return null;
  const compactLower = cleaned.replace(/\s+/g, "").toLowerCase();
  if (compactLower.startsWith("//")) return null;
  if (FORBIDDEN_SCHEME_RE.test(compactLower)) return null;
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
function stripHtmlCommentsOutsideFences(markdown) {
  const lines = markdown.split(`
`);
  const out = [];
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
  return out.join(`
`);
}
function findMatchingBracket(text, openIdx) {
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
function parseLinkDestination(text, openParenIdx) {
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
  let title;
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
function findInlineClosingDelimiter(text, startIdx, delim) {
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
function isWordChar(ch) {
  return Boolean(ch && /[0-9A-Za-z_]/.test(ch));
}
function renderInlineCodeSpan(text, startIdx) {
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
function tryRenderInlineImage(text, startIdx, options) {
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
function tryRenderInlineLink(text, startIdx, options, depth) {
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
function tryRenderInlineDecoration(text, startIdx, options, depth) {
  const ch = text[startIdx] ?? "";
  if (text.startsWith("~~", startIdx) && !/\s/.test(text[startIdx + 2] ?? "")) {
    const closeIdx = findInlineClosingDelimiter(text, startIdx + 2, "~~");
    if (closeIdx !== -1) {
      return {
        html: `<del>${renderInline(text.slice(startIdx + 2, closeIdx), options, depth + 1)}</del>`,
        nextIdx: closeIdx + 2,
      };
    }
  }
  if (
    text.startsWith("***", startIdx) &&
    !/\s/.test(text[startIdx + 3] ?? "")
  ) {
    const closeIdx = findInlineClosingDelimiter(text, startIdx + 3, "***");
    if (closeIdx !== -1) {
      return {
        html: `<strong><em>${renderInline(text.slice(startIdx + 3, closeIdx), options, depth + 1)}</em></strong>`,
        nextIdx: closeIdx + 3,
      };
    }
  }
  if (
    (text.startsWith("**", startIdx) ||
      (text.startsWith("__", startIdx) && !isWordChar(text[startIdx - 1]))) &&
    !/\s/.test(text[startIdx + 2] ?? "")
  ) {
    const delim = text.slice(startIdx, startIdx + 2);
    const closeIdx = findInlineClosingDelimiter(text, startIdx + 2, delim);
    if (
      closeIdx !== -1 &&
      (delim === "**" || !isWordChar(text[closeIdx + 2]))
    ) {
      return {
        html: `<strong>${renderInline(text.slice(startIdx + 2, closeIdx), options, depth + 1)}</strong>`,
        nextIdx: closeIdx + 2,
      };
    }
  }
  if (
    (ch === "*" || (ch === "_" && !isWordChar(text[startIdx - 1]))) &&
    text[startIdx + 1] !== ch &&
    !/\s/.test(text[startIdx + 1] ?? "")
  ) {
    const closeIdx = findInlineClosingDelimiter(text, startIdx + 1, ch);
    if (closeIdx !== -1 && (ch === "*" || !isWordChar(text[closeIdx + 1]))) {
      return {
        html: `<em>${renderInline(text.slice(startIdx + 1, closeIdx), options, depth + 1)}</em>`,
        nextIdx: closeIdx + 1,
      };
    }
  }
  return null;
}
function renderInline(text, options, depth = 0) {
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
function extractPlainText(markdownInline) {
  return markdownInline
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`+([^`]+)`+/g, "$1")
    .replace(/(\*\*\*|\*\*|\*|___|__|_|~~)/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
function slugifyHeading(plainText) {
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
function allocateHeadingId(plainText, usedIds) {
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

// src/readme.ts
var SAFE_LANG_RE = /^[a-zA-Z0-9_+-]+$/;
var ALERT_HEADER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
var MAX_BLOCK_DEPTH = 8;
function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells = [];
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
function parseTableDelimiterRow(line) {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments = [];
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
function matchListItem(line) {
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
function isHorizontalRule(line) {
  return /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line);
}
function isBlockStart(lines, index) {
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
function renderListBlock(lines, startIdx, ctx) {
  const first = matchListItem(lines[startIdx] ?? "");
  if (!first) return { html: "", nextIdx: startIdx };
  const baseIndent = first.indent;
  const tag = first.ordered ? "ol" : "ul";
  const items = [];
  let i = startIdx;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      const nextLine = lines[i + 1];
      const nextMatch = nextLine ? matchListItem(nextLine) : null;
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
      const lastIdx = items.length - 1;
      if (lastIdx >= 0 && items[lastIdx]) {
        items[lastIdx] = items[lastIdx].replace(
          /<\/li>$/,
          `
${nested.html}
</li>`,
        );
      } else {
        items.push(`<li>${nested.html}</li>`);
      }
      i = nested.nextIdx;
      continue;
    }
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(itemMatch.body);
    if (taskMatch?.[1] !== undefined && taskMatch[2] !== undefined) {
      const checked = taskMatch[1].toLowerCase() === "x";
      const checkedAttr = checked ? " checked" : "";
      items.push(
        `<li class="task-list-item"><input type="checkbox" disabled${checkedAttr} /> ${renderInline(taskMatch[2], ctx.options)}</li>`,
      );
    } else {
      items.push(`<li>${renderInline(itemMatch.body, ctx.options)}</li>`);
    }
    i++;
  }
  return {
    html: `<${tag}>
${items.join(`
`)}
</${tag}>`,
    nextIdx: i,
  };
}
function renderQuoteOrAlertBlock(lines, startIdx, ctx) {
  const quoteLines = [];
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
      html: `<div class="markdown-alert markdown-alert-${alertClass}" data-alert="${alertType}">
<p class="markdown-alert-title">${alertType}</p>${
        bodyHtml
          ? `
${bodyHtml}`
          : ""
      }
</div>`,
      nextIdx: i,
    };
  }
  const innerHtml = renderBlocks(quoteLines, {
    ...ctx,
    collectToc: false,
    depth: ctx.depth + 1,
  });
  return {
    html: `<blockquote>
${innerHtml}
</blockquote>`,
    nextIdx: i,
  };
}
function renderTableBlock(lines, startIdx, alignments, ctx) {
  const headerCells = splitTableRow(lines[startIdx] ?? "");
  const colCount = Math.max(headerCells.length, alignments.length);
  const renderCell = (tag, content, colIdx) => {
    const align = alignments[colIdx] ?? null;
    const styleAttr = align ? ` style="text-align:${align}"` : "";
    return `<${tag}${styleAttr}>${renderInline(content, ctx.options)}</${tag}>`;
  };
  const headerHtml = Array.from({ length: colCount }, (_, idx) =>
    renderCell("th", headerCells[idx] ?? "", idx),
  ).join("");
  let i = startIdx + 2;
  const bodyRows = [];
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
    bodyRows.length > 0
      ? `
<tbody>
${bodyRows.join(`
`)}
</tbody>`
      : "";
  return {
    html: `<table>
<thead>
<tr>${headerHtml}</tr>
</thead>${tbodyHtml}
</table>`,
    nextIdx: i,
  };
}
function renderBlocks(lines, ctx) {
  if (ctx.depth > MAX_BLOCK_DEPTH) {
    return `<p>${escapeHtml(
      lines.join(`
`),
    )}</p>`;
  }
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i++;
      continue;
    }
    const fenceOpen = /^ {0,3}(`{3,})([^`]*)$/.exec(line);
    if (fenceOpen?.[1]) {
      const fenceLen = fenceOpen[1].length;
      const rawLang = (fenceOpen[2] ?? "").trim().split(/\s+/)[0] ?? "";
      const langClass = SAFE_LANG_RE.test(rawLang)
        ? ` class="language-${escapeHtml(rawLang)}"`
        : "";
      const codeLines = [];
      i++;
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
      blocks.push(
        `<pre><code${langClass}>${escapeHtml(
          codeLines.join(`
`),
        )}</code></pre>`,
      );
      continue;
    }
    const headingMatch = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (headingMatch?.[1] && headingMatch[2] !== undefined) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2].trim();
      const plainText = extractPlainText(rawText);
      const id = allocateHeadingId(plainText, ctx.usedIds);
      if (ctx.collectToc && level <= 4) {
        ctx.toc.push({
          level,
          id,
          text: plainText,
        });
      }
      if (!ctx.title && level === 1) {
        ctx.title = plainText;
      }
      blocks.push(
        `<h${level} id="${escapeHtml(id)}">${renderInline(rawText, ctx.options)}</h${level}>`,
      );
      i++;
      continue;
    }
    if (isHorizontalRule(line)) {
      blocks.push("<hr />");
      i++;
      continue;
    }
    if (/^ {0,3}>\s?/.test(line)) {
      const renderedQuote = renderQuoteOrAlertBlock(lines, i, ctx);
      blocks.push(renderedQuote.html);
      i = renderedQuote.nextIdx;
      continue;
    }
    if (i + 1 < lines.length && line.includes("|")) {
      const alignments = parseTableDelimiterRow(lines[i + 1] ?? "");
      if (alignments) {
        const renderedTable = renderTableBlock(lines, i, alignments, ctx);
        blocks.push(renderedTable.html);
        i = renderedTable.nextIdx;
        continue;
      }
    }
    if (matchListItem(line) !== null) {
      const rendered = renderListBlock(lines, i, ctx);
      if (rendered.html) {
        blocks.push(rendered.html);
      }
      i = rendered.nextIdx;
      continue;
    }
    const paraLines = [];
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
        const rendered = renderInline(content.trim(), ctx.options);
        if (isLast) return rendered;
        return hasHardBreak
          ? `${rendered}<br />`
          : `${rendered}
`;
      })
      .join("");
    blocks.push(`<p>${paraHtml}</p>`);
  }
  return blocks.join(`
`);
}
function renderSafeReadmeMarkdown(markdown, options = {}) {
  const normalized = markdown.replace(
    /\r\n?/g,
    `
`,
  );
  const withoutComments = stripHtmlCommentsOutsideFences(normalized);
  const lines = withoutComments.split(`
`);
  const ctx = {
    options,
    toc: [],
    usedIds: new Set(),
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
function resolveSafeReadmeFile(cwd, readmeFile) {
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
function loadAndRenderAppReadme(options = {}) {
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
export { loadAndRenderAppReadme, renderSafeReadmeMarkdown, sanitizeReadmeUrl };
