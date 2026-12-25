/**
 * カスタム CSS サニタイザ・トークン検証・HTML 埋込 JSON エスケープ (`@ankred/toolkit-dev/sanitizeCss`)
 *
 * ユーザー提供のカスタム CSS から NULL / 制御文字・未閉じを含むコメント除去・
 * 行継続および 16 進/単文字エスケープ復号・不動点反復サニタイズを行い、
 * `@import` / `@charset` / `@namespace`・`expression()`・`image-set()`・`src()`・
 * `-moz-binding:`・`behavior:`・HTML タグ・危険な `url(...)` 参照を多層遮断する。
 * 外部ランタイム依存および `Bun.` グローバル非依存。
 */

/** カスタム CSS の最大許容長（文字数） */
export const MAX_CUSTOM_CSS_LENGTH = 65_536;

/** CSS カスタムプロパティ（トークン）値の最大許容長（文字数） */
const MAX_CSS_TOKEN_VALUE_LENGTH = 256;

/** `sanitizeCustomCss` のオプション */
export interface SanitizeCssOptions {
  /** 最大許容文字数（既定: `MAX_CUSTOM_CSS_LENGTH` = 65,536） */
  maxLength?: number;
  /** `https:` 外部 URL の `url(...)` / `image-set(...)` 参照を許可するか（既定: `false`） */
  allowHttpsUrls?: boolean;
  /** 安全なラスタ画像 base64 data URI（png/jpeg/jpg/webp/gif/avif）を許可するか（既定: `true`） */
  allowSafeDataImages?: boolean;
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
const CSS_CLOSED_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const CSS_UNCLOSED_COMMENT_RE = /\/\*[\s\S]*$/g;
const CSS_ESCAPE_TOKEN_RE =
  /\\(?:\r\n|[\r\n\f])|\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|\\([^\r\n\f0-9a-fA-F])/g;
const CSS_TOKEN_NAME_RE = /^--[a-zA-Z0-9_-]{1,64}$/;
const SAFE_FRAGMENT_URL_RE = /^#[A-Za-z0-9_-]+$/;
const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-z0-9+/=]+$/i;
const DANGEROUS_HTML_TAG_RE =
  /<\/?\s*(?:style|script|link|meta|iframe|object|embed)\b[^>]*>?/gi;
const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript)\s*:/gi;
const DANGEROUS_DATA_SCHEME_RE =
  /(?<![a-zA-Z0-9_-])data\s*:(?!image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-z0-9+/=]+)/gi;
const DANGEROUS_DECODED_PROBE_RE =
  /@(?:import|charset|namespace)\b|(?<![a-zA-Z0-9_-])(?:expression|url|(?:-webkit-)?image-set|src)\s*\(|(?<![a-zA-Z0-9_-])(?:-moz-binding|behavior)\s*:|(?:javascript|vbscript|data)\s*:|<\/?\s*(?:style|script|link|meta|iframe|object|embed)\b|<|\/\*|<!--|-->/i;

/**
 * CSS コメント（未閉じコメント含む）を反復除去する
 */
export function stripCssComments(css: string): string {
  let current = css;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = current
      .replace(CSS_CLOSED_COMMENT_RE, "")
      .replace(CSS_UNCLOSED_COMMENT_RE, "");
    if (next === current) break;
    current = next;
  }
  return current;
}

/**
 * CSS エスケープシーケンス（行継続・`\xx...` 16 進エスケープ・`\c` 単文字エスケープ）を復号する
 */
export function decodeCssEscapes(css: string): string {
  return css.replace(
    CSS_ESCAPE_TOKEN_RE,
    (_match, hex?: string, escapedChar?: string) => {
      if (hex !== undefined) {
        const codePoint = Number.parseInt(hex, 16);
        if (
          !Number.isFinite(codePoint) ||
          codePoint <= 0 ||
          codePoint > 0x10ffff ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) {
          return "\ufffd";
        }
        return String.fromCodePoint(codePoint);
      }
      if (escapedChar !== undefined) {
        return escapedChar;
      }
      return "";
    },
  );
}

/**
 * CSS カスタムプロパティ名が安全な形式（`--[a-zA-Z0-9_-]{1,64}`）か検証する
 */
export function isValidCssTokenName(name: string): boolean {
  return CSS_TOKEN_NAME_RE.test(name);
}

/**
 * CSS カスタムプロパティ値からインジェクション構文（`;` / `{` / `}` / `url(` / 制御文字等）を遮断して検証する
 */
export function sanitizeCssTokenValue(
  rawValue: string | undefined,
): string | null {
  if (typeof rawValue !== "string") return null;
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.length > MAX_CSS_TOKEN_VALUE_LENGTH) return null;

  if (/[\u0000-\u001f\u007f;{}<>\\!]/.test(trimmed)) {
    return null;
  }
  if (
    trimmed.includes("/*") ||
    trimmed.includes("*/") ||
    trimmed.includes("//")
  ) {
    return null;
  }
  if (
    /(?:(?<![a-zA-Z0-9_-])(?:url|image-set|-webkit-image-set|expression|src)\s*\(|(?:javascript|vbscript|data)\s*:|@(?:import|charset|namespace)\b|(?<![a-zA-Z0-9_-])(?:-moz-binding|behavior)\s*:)/i.test(
      trimmed,
    )
  ) {
    return null;
  }
  if (!/^[a-zA-Z0-9\s#.,()%+\-/*_'"\u00a0-\uffff-]+$/.test(trimmed)) {
    return null;
  }

  let quote: '"' | "'" | null = null;
  let parenDepth = 0;
  for (const ch of trimmed) {
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth < 0) return null;
    }
  }
  if (quote !== null || parenDepth !== 0) {
    return null;
  }

  return trimmed;
}

/**
 * HTML `<script>` 要素内へ埋め込む JSON 文字列の `<` / `>` / `&` / `\u2028` / `\u2029` を安全にエスケープする
 */
export function serializeJsonForHtmlScript(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return "null";
  return serialized
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function isSafeCssUrl(
  rawValue: string,
  allowHttpsUrls: boolean,
  allowSafeDataImages: boolean,
  allowFragment: boolean,
): boolean {
  if (rawValue.includes("\\")) return false;
  const unquoted = rawValue
    .trim()
    .replace(/^(['"])([\s\S]*)\1$/, "$2")
    .trim();
  const compact = unquoted.replace(/\s+/g, "");
  if (!compact) return false;

  const compactLower = compact.toLowerCase();
  if (
    compactLower.startsWith("javascript:") ||
    compactLower.startsWith("vbscript:") ||
    compactLower.startsWith("file:") ||
    compactLower.startsWith("blob:") ||
    compactLower.startsWith("//")
  ) {
    return false;
  }

  if (allowFragment && SAFE_FRAGMENT_URL_RE.test(compact)) {
    return true;
  }

  if (compactLower.startsWith("data:")) {
    if (!allowSafeDataImages) return false;
    return SAFE_RASTER_DATA_URI_RE.test(compact);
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

function findAtRuleEndIndex(input: string, startIdx: number): number {
  let idx = startIdx;
  let quote: '"' | "'" | null = null;
  let parenDepth = 0;
  let braceDepth = 0;

  while (idx < input.length) {
    const ch = input[idx];
    if (quote) {
      if (ch === "\\" && idx + 1 < input.length) {
        idx += 2;
        continue;
      }
      if (ch === quote) quote = null;
      idx += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      idx += 1;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      if (braceDepth === 0) break;
      braceDepth -= 1;
      if (braceDepth === 0 && parenDepth === 0) return idx + 1;
    } else if (ch === ";" && parenDepth === 0 && braceDepth === 0) {
      return idx + 1;
    }
    idx += 1;
  }

  return idx;
}

/** 引用符・括弧ネスト・改行分断を考慮して禁止 `@import` / `@charset` / `@namespace` を除去する */
function stripDangerousAtRules(
  input: string,
  reasons: Set<string>,
): { output: string; changed: boolean } {
  const pattern = /@(?:import|charset|namespace)\b/gi;
  let result = "";
  let cursor = 0;
  let changed = false;
  let match = pattern.exec(input);

  while (match !== null) {
    changed = true;
    const ruleName = match[0].toLowerCase();
    reasons.add(`禁止アットルールを除去: ${ruleName}`);
    result += input.slice(cursor, match.index);

    const idx = findAtRuleEndIndex(input, pattern.lastIndex);
    cursor = idx;
    pattern.lastIndex = idx;
    match = pattern.exec(input);
  }

  result += input.slice(cursor);
  return { output: result, changed };
}

/** 複数行にまたがる `-moz-binding:` / `behavior:` 宣言を安全に除去する */
function stripDangerousDeclarations(
  input: string,
  reasons: Set<string>,
): { output: string; changed: boolean } {
  const pattern = /(?<![a-zA-Z0-9_-])(?:-moz-binding|behavior)\s*:/gi;
  let result = "";
  let cursor = 0;
  let changed = false;
  let match = pattern.exec(input);

  while (match !== null) {
    changed = true;
    const propName = match[0].split(":", 1)[0]?.trim().toLowerCase() ?? "";
    reasons.add(`禁止プロパティを除去: ${propName}`);
    result += input.slice(cursor, match.index);

    let idx = pattern.lastIndex;
    let quote: '"' | "'" | null = null;
    let parenDepth = 0;

    while (idx < input.length) {
      const ch = input[idx];
      if (quote) {
        if (ch === "\\" && idx + 1 < input.length) {
          idx += 2;
          continue;
        }
        if (ch === quote) quote = null;
        idx += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        idx += 1;
        continue;
      }
      if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")" && parenDepth > 0) {
        parenDepth -= 1;
      } else if (ch === ";" && parenDepth === 0) {
        idx += 1;
        break;
      } else if (ch === "}" && parenDepth === 0) {
        break;
      }
      idx += 1;
    }

    cursor = idx;
    pattern.lastIndex = idx;
    match = pattern.exec(input);
  }

  result += input.slice(cursor);
  return { output: result, changed };
}

/** 括弧ネスト・引用符を考慮しながら CSS 関数呼び出しを走査・置換する */
function replaceCssFunctionCalls(
  input: string,
  pattern: RegExp,
  replacer: (fullMatch: string, inner: string, closed: boolean) => string,
): { output: string; changed: boolean } {
  const flags = pattern.flags.includes("g")
    ? pattern.flags
    : `${pattern.flags}g`;
  const matcher = new RegExp(pattern.source, flags);

  let result = "";
  let cursor = 0;
  let changed = false;
  let match = matcher.exec(input);

  while (match !== null) {
    result += input.slice(cursor, match.index);
    const innerStart = matcher.lastIndex;
    let idx = innerStart;
    let depth = 1;
    let quote: '"' | "'" | null = null;
    let closed = false;

    while (idx < input.length) {
      const ch = input[idx];
      if (quote) {
        if (ch === "\\" && idx + 1 < input.length) {
          idx += 2;
          continue;
        }
        if (ch === quote) quote = null;
        idx += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        idx += 1;
        continue;
      }
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          closed = true;
          idx += 1;
          break;
        }
      } else if (ch === "}" && depth === 1) {
        break;
      } else if (
        ch === ";" &&
        depth === 1 &&
        !/^;base64,[a-z0-9+/=]+\s*\)/i.test(input.slice(idx))
      ) {
        break;
      }
      idx += 1;
    }

    const fullCall = input.slice(match.index, idx);
    const inner = closed
      ? input.slice(innerStart, idx - 1)
      : input.slice(innerStart, idx);
    const replaced = replacer(fullCall, inner, closed);
    if (replaced !== fullCall) {
      changed = true;
    }
    result += replaced;
    cursor = idx;
    matcher.lastIndex = idx;
    match = matcher.exec(input);
  }

  result += input.slice(cursor);
  return { output: result, changed };
}

/** `image-set(...)` / `-webkit-image-set(...)` 内部の全 URL・文字列リテラル候補を厳格検査する */
function sanitizeImageSetCalls(
  input: string,
  allowHttpsUrls: boolean,
  allowSafeDataImages: boolean,
  reasons: Set<string>,
): { output: string; changed: boolean } {
  return replaceCssFunctionCalls(
    input,
    /(?<![a-zA-Z0-9_-])(?:-webkit-)?image-set\s*\(/gi,
    (full, rawInner, closed) => {
      if (!closed) {
        reasons.add("未閉じまたは危険な image-set(...) を除去");
        return "none";
      }

      const decodedInner = stripCssComments(decodeCssEscapes(rawInner));
      let hasUnsafeCandidate = false;
      const withoutUrls = replaceCssFunctionCalls(
        decodedInner,
        /(?<![a-zA-Z0-9_-])url\s*\(/gi,
        (_uFull, uInner, uClosed) => {
          if (
            !uClosed ||
            !isSafeCssUrl(uInner, allowHttpsUrls, allowSafeDataImages, false)
          ) {
            hasUnsafeCandidate = true;
          }
          return " ";
        },
      ).output;

      if (hasUnsafeCandidate) {
        reasons.add("危険または未許可の image-set(...) 参照を除去");
        return "none";
      }

      const withoutTypeFn = replaceCssFunctionCalls(
        withoutUrls,
        /(?<![a-zA-Z0-9_-])type\s*\(/gi,
        (_tFull, tInner, tClosed) => {
          const mime = tInner.trim().replace(/^["']|["']$/g, "");
          if (
            !tClosed ||
            !/^image\/(?:png|jpeg|jpg|webp|gif|avif)$/i.test(mime)
          ) {
            hasUnsafeCandidate = true;
          }
          return " ";
        },
      ).output;

      const stringLiteralPattern = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g;
      for (const literalMatch of withoutTypeFn.matchAll(stringLiteralPattern)) {
        const literal = literalMatch[1] ?? literalMatch[2] ?? "";
        if (
          !isSafeCssUrl(literal, allowHttpsUrls, allowSafeDataImages, false)
        ) {
          hasUnsafeCandidate = true;
          break;
        }
      }

      if (hasUnsafeCandidate) {
        reasons.add("危険または未許可の image-set(...) 参照を除去");
        return "none";
      }

      return full;
    },
  );
}

function neutralizeDangerousCssSchemes(
  input: string,
  allowSafeDataImages: boolean,
  reasons: Set<string>,
): string {
  let working = input;
  const beforeScheme = working;
  working = working.replace(DANGEROUS_SCHEME_RE, "blocked:");
  if (working !== beforeScheme) {
    reasons.add("危険なスキーム (javascript: / vbscript:) を無効化");
  }

  const beforeData = working;
  if (!allowSafeDataImages) {
    working = working.replace(/(?<![a-zA-Z0-9_-])data\s*:/gi, "blocked:");
    if (working !== beforeData) {
      reasons.add("data: スキームを無効化");
    }
  } else {
    working = working.replace(DANGEROUS_DATA_SCHEME_RE, "blocked:");
    if (working !== beforeData) {
      reasons.add("未許可の data: スキームを無効化");
    }
  }

  if (working.includes("<")) {
    working = working.replace(/</g, "");
    reasons.add("安全でない '<' 記号を除去");
  }
  return working;
}

function stripCssCommentsAndTagsPass(
  input: string,
  reasons: Set<string>,
): string {
  let working = input;
  const beforeUnclosed = working.replace(CSS_CLOSED_COMMENT_RE, "");
  working = stripCssComments(working);
  if (working !== beforeUnclosed) {
    reasons.add("未閉じの CSS コメントを除去");
  }

  if (working.includes("\\")) {
    const decodedProbe = stripCssComments(decodeCssEscapes(working));
    if (
      decodedProbe !== working &&
      DANGEROUS_DECODED_PROBE_RE.test(decodedProbe)
    ) {
      reasons.add("CSS エスケープによる危険構文を正規化・検査");
      working = decodedProbe;
    }
  }

  if (working.includes("<") || working.includes("-->")) {
    const beforeHtmlComment = working;
    working = working.replace(/<!--|-->/g, "");
    if (working !== beforeHtmlComment) {
      reasons.add("HTML コメント記法 (<!-- / -->) を除去");
    }
  }

  const beforeTags = working;
  working = working.replace(DANGEROUS_HTML_TAG_RE, "");
  if (working !== beforeTags) {
    reasons.add("危険な HTML タグを除去");
  }
  return working;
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
  const allowSafeDataImages = options.allowSafeDataImages ?? true;
  const reasons = new Set<string>();

  if (typeof rawCss !== "string" || rawCss.length === 0) {
    return { css: "", truncated: false, blockedReasons: [] };
  }

  let working = rawCss.replace(CONTROL_CHARS_RE, "");
  const truncated = working.length > maxLength;
  if (truncated) {
    working = working.slice(0, maxLength);
    reasons.add(`最大長超過 (${maxLength} 文字で切り詰め)`);
  }

  // コメント除去・エスケープ復号検査・危険構文除去を不動点まで最大 8 回反復
  for (let pass = 0; pass < 8; pass += 1) {
    const before = working;

    working = stripCssCommentsAndTagsPass(working, reasons);
    working = stripDangerousAtRules(working, reasons).output;
    working = stripDangerousDeclarations(working, reasons).output;

    working = replaceCssFunctionCalls(
      working,
      /(?<![a-zA-Z0-9_-])expression\s*\(/gi,
      () => {
        reasons.add("危険な式 (expression) を除去");
        return "none";
      },
    ).output;

    working = replaceCssFunctionCalls(
      working,
      /(?<![a-zA-Z0-9_-])src\s*\(/gi,
      () => {
        reasons.add("危険な関数 (src) を除去");
        return "none";
      },
    ).output;

    working = sanitizeImageSetCalls(
      working,
      allowHttpsUrls,
      allowSafeDataImages,
      reasons,
    ).output;

    working = replaceCssFunctionCalls(
      working,
      /(?<![a-zA-Z0-9_-])url\s*\(/gi,
      (full, rawInner, closed) => {
        if (
          closed &&
          isSafeCssUrl(rawInner, allowHttpsUrls, allowSafeDataImages, true)
        ) {
          return full;
        }
        reasons.add("危険または未許可の url(...) 参照を除去");
        return "none";
      },
    ).output;

    working = neutralizeDangerousCssSchemes(
      working,
      allowSafeDataImages,
      reasons,
    );

    if (working === before) {
      break;
    }
  }

  return {
    css: working.trim(),
    truncated,
    blockedReasons: Array.from(reasons),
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
