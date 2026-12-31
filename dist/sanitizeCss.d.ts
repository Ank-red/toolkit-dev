/**
 * カスタム CSS サニタイザ・トークン検証・HTML 埋込 JSON エスケープ (`@ankred/toolkit-dev/sanitizeCss`)
 *
 * ユーザー提供のカスタム CSS から NULL / 制御文字・未閉じを含むコメント除去・ 行継続および 16
 * 進/単文字エスケープ復号・不動点反復サニタイズを行い、 `@import` / `@charset` /
 * `@namespace`・`expression()`・`image-set()`・`src()`・
 * `-moz-binding:`・`behavior:`・HTML タグ・危険な `url(...)` 参照を多層遮断する。 外部ランタイム依存および
 * `Bun.` グローバル非依存。
 */
/** カスタム CSS の最大許容長（文字数） */
export declare const MAX_CUSTOM_CSS_LENGTH = 65536;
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
/** CSS コメント（未閉じコメント含む）を反復除去する */
export declare function stripCssComments(css: string): string;
/** CSS エスケープシーケンス（行継続・`\xx...` 16 進エスケープ・`\c` 単文字エスケープ）を復号する */
export declare function decodeCssEscapes(css: string): string;
/** CSS カスタムプロパティ名が安全な形式（`--[a-zA-Z0-9_-]{1,64}`）か検証する */
export declare function isValidCssTokenName(name: string): boolean;
/** CSS カスタムプロパティ値からインジェクション構文（`;` / `{` / `}` / `url(` / 制御文字等）を遮断して検証する */
export declare function sanitizeCssTokenValue(
  rawValue: string | undefined,
): string | null;
/**
 * HTML `<script>` 要素内へ埋め込む JSON 文字列の `<` / `>` / `&` / `\u2028` / `\u2029`
 * を安全にエスケープする
 */
export declare function serializeJsonForHtmlScript(value: unknown): string;
/** カスタム CSS をサニタイズし、結果と遮断理由の詳細レポートを返す */
export declare function inspectCustomCss(
  rawCss: string,
  options?: SanitizeCssOptions,
): SanitizeCssReport;
/** カスタム CSS をサニタイズし、安全な CSS 文字列のみを返す */
export declare function sanitizeCustomCss(
  rawCss: string,
  options?: SanitizeCssOptions,
): string;
