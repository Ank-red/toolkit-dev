/**
 * カスタム CSS サニタイザ (`@ankred/toolkit-dev/sanitizeCss`)
 *
 * ユーザー提供のカスタム CSS からコメント除去・CSS エスケープ復号を行い、
 * `@import`・`javascript:`・`expression()`・危険な `url(...)` 参照を遮断する。
 * 外部ランタイム依存および `Bun.` グローバル非依存。
 */

/** カスタム CSS の最大許容長（文字数） */
export const MAX_CUSTOM_CSS_LENGTH = 65_536;

/** `sanitizeCustomCss` のオプション */
export interface SanitizeCssOptions {
  /** 最大許容文字数（既定: `MAX_CUSTOM_CSS_LENGTH` = 65,536） */
  maxLength?: number;
  /** `https:` 外部 URL の `url(...)` 参照を許可するか（既定: `false`） */
  allowHttpsUrls?: boolean;
}

/** `inspectCustomCss` の診断結果 */
export interface SanitizeCssReport {
  /** サニタイズ済み CSS 文字列 */
  css: string;
  /** 最大長超過により切り詰めが発生したか */
  truncated: boolean;
  /** 検出・遮断された危険パターンの説明一覧 */
  blockedReasons: string[];
}

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const FORBIDDEN_AT_RULE_RE =
  /@(?:import|charset|namespace)\b[^;{]*(?:;|\{[^}]*\})?/gi;
const DANGEROUS_EXPRESSION_RE =
  /(?:expression\s*\(|-moz-binding\s*:|behavior\s*:)/i;
const DANGEROUS_PROPERTY_RE =
  /^\s*(?:-moz-binding|behavior)\s*:[^;}]*(?:;|$)/gim;
const URL_FUNC_RE = /url\s*\(([^)]*)\)/gi;

/**
 * CSS コメント（`/* ... *\/`）を安全に除去する
 */
export function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * CSS エスケープシーケンス（`\xx...` 16進エスケープおよび `\c` 文字エスケープ）を復号する
 */
export function decodeCssEscapes(css: string): string {
  return css.replace(
    /\\([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|\\([^\r\n\f])/gi,
    (_match, hex?: string, escapedChar?: string) => {
      if (hex !== undefined) {
        const codePoint = Number.parseInt(hex, 16);
        if (
          !Number.isFinite(codePoint) ||
          codePoint === 0 ||
          codePoint > 0x10ffff ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) {
          return "\ufffd";
        }
        return String.fromCodePoint(codePoint);
      }
      return escapedChar ?? "";
    },
  );
}

function isSafeCssUrl(rawValue: string, allowHttpsUrls: boolean): boolean {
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

  // 安全なローカルフラグメント（例: url(#clip-path)）は許可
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

/**
 * カスタム CSS をサニタイズし、結果と遮断理由の詳細レポートを返す
 */
export function inspectCustomCss(
  rawCss: string,
  options: SanitizeCssOptions = {},
): SanitizeCssReport {
  const maxLength = options.maxLength ?? MAX_CUSTOM_CSS_LENGTH;
  const allowHttpsUrls = options.allowHttpsUrls ?? false;
  const blockedReasons: string[] = [];

  if (typeof rawCss !== "string" || rawCss.length === 0) {
    return { css: "", truncated: false, blockedReasons };
  }

  const truncated = rawCss.length > maxLength;
  const sliced = truncated ? rawCss.slice(0, maxLength) : rawCss;
  if (truncated) {
    blockedReasons.push(`最大長超過 (${maxLength} 文字で切り詰め)`);
  }

  // 制御文字・コメント除去 → エスケープ復号（偽装された @import / javascript: 等を可視化）
  const normalized = decodeCssEscapes(
    stripCssComments(sliced.replace(CONTROL_CHARS_RE, "")),
  );

  // @import / @charset / @namespace 遮断
  let sanitized = normalized.replace(FORBIDDEN_AT_RULE_RE, (match) => {
    const ruleName = match.split(/[\s;{]/, 1)[0] ?? "@rule";
    blockedReasons.push(`禁止アットルールを除去: ${ruleName.toLowerCase()}`);
    return "";
  });

  // 危険なプロパティ（-moz-binding / behavior）除去
  sanitized = sanitized.replace(DANGEROUS_PROPERTY_RE, (match) => {
    const propName = match.split(":", 1)[0]?.trim() ?? "property";
    blockedReasons.push(`禁止プロパティを除去: ${propName.toLowerCase()}`);
    return "";
  });

  // expression(...) を含む値を無害化
  if (DANGEROUS_EXPRESSION_RE.test(sanitized)) {
    blockedReasons.push("危険な式 (expression / binding / behavior) を除去");
    sanitized = sanitized.replace(/expression\s*\([^)]*\)/gi, "none");
  }

  // url(...) の厳格検証
  sanitized = sanitized.replace(URL_FUNC_RE, (_match, inner: string) => {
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

/**
 * カスタム CSS をサニタイズし、安全な CSS 文字列のみを返す
 */
export function sanitizeCustomCss(
  rawCss: string,
  options: SanitizeCssOptions = {},
): string {
  return inspectCustomCss(rawCss, options).css;
}
