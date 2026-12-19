// src/sanitizeCss.ts
var MAX_CUSTOM_CSS_LENGTH = 65536;
var CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
var FORBIDDEN_AT_RULE_RE =
  /@(?:import|charset|namespace)\b[^;{]*(?:;|\{[^}]*\})?/gi;
var DANGEROUS_EXPRESSION_RE =
  /(?:expression\s*\(|-moz-binding\s*:|behavior\s*:)/i;
var DANGEROUS_PROPERTY_RE = /^\s*(?:-moz-binding|behavior)\s*:[^;}]*(?:;|$)/gim;
var URL_FUNC_RE = /url\s*\(([^)]*)\)/gi;
function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}
function decodeCssEscapes(css) {
  return css.replace(
    /\\([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|\\([^\r\n\f])/gi,
    (_match, hex, escapedChar) => {
      if (hex !== undefined) {
        const codePoint = Number.parseInt(hex, 16);
        if (
          !Number.isFinite(codePoint) ||
          codePoint === 0 ||
          codePoint > 1114111 ||
          (codePoint >= 55296 && codePoint <= 57343)
        ) {
          return "�";
        }
        return String.fromCodePoint(codePoint);
      }
      return escapedChar ?? "";
    },
  );
}
function isSafeCssUrl(rawValue, allowHttpsUrls) {
  const unquoted = rawValue
    .trim()
    .replace(/^(['"])([\s\S]*)\1$/, "$2")
    .trim();
  if (!unquoted) return false;
  if (unquoted.includes("\\")) return false;
  const compactLower = unquoted.replace(/\s+/g, "").toLowerCase();
  if (
    compactLower.startsWith("javascript:") ||
    compactLower.startsWith("vbscript:") ||
    compactLower.startsWith("data:") ||
    compactLower.startsWith("file:") ||
    compactLower.startsWith("blob:") ||
    compactLower.startsWith("//")
  ) {
    return false;
  }
  if (/^#[A-Za-z0-9_-]+$/.test(unquoted)) {
    return true;
  }
  if (allowHttpsUrls && /^https:\/\//i.test(unquoted)) {
    try {
      const parsed = new URL(unquoted);
      return parsed.protocol === "https:";
    } catch {
      return false;
    }
  }
  return false;
}
function inspectCustomCss(rawCss, options = {}) {
  const maxLength = options.maxLength ?? MAX_CUSTOM_CSS_LENGTH;
  const allowHttpsUrls = options.allowHttpsUrls ?? false;
  const blockedReasons = [];
  if (typeof rawCss !== "string" || rawCss.length === 0) {
    return { css: "", truncated: false, blockedReasons };
  }
  const truncated = rawCss.length > maxLength;
  const sliced = truncated ? rawCss.slice(0, maxLength) : rawCss;
  if (truncated) {
    blockedReasons.push(`最大長超過 (${maxLength} 文字で切り詰め)`);
  }
  const normalized = decodeCssEscapes(
    stripCssComments(sliced.replace(CONTROL_CHARS_RE, "")),
  );
  let sanitized = normalized.replace(FORBIDDEN_AT_RULE_RE, (match) => {
    const ruleName = match.split(/[\s;{]/, 1)[0] ?? "@rule";
    blockedReasons.push(`禁止アットルールを除去: ${ruleName.toLowerCase()}`);
    return "";
  });
  sanitized = sanitized.replace(DANGEROUS_PROPERTY_RE, (match) => {
    const propName = match.split(":", 1)[0]?.trim() ?? "property";
    blockedReasons.push(`禁止プロパティを除去: ${propName.toLowerCase()}`);
    return "";
  });
  if (DANGEROUS_EXPRESSION_RE.test(sanitized)) {
    blockedReasons.push("危険な式 (expression / binding / behavior) を除去");
    sanitized = sanitized.replace(/expression\s*\([^)]*\)/gi, "none");
  }
  sanitized = sanitized.replace(URL_FUNC_RE, (_match, inner) => {
    if (isSafeCssUrl(inner, allowHttpsUrls)) {
      return `url(${inner.trim()})`;
    }
    blockedReasons.push("危険または未許可の url(...) 参照を除去");
    return "none";
  });
  return {
    css: sanitized.trim(),
    truncated,
    blockedReasons,
  };
}
function sanitizeCustomCss(rawCss, options = {}) {
  return inspectCustomCss(rawCss, options).css;
}
export {
  MAX_CUSTOM_CSS_LENGTH,
  decodeCssEscapes,
  inspectCustomCss,
  sanitizeCustomCss,
  stripCssComments,
};
