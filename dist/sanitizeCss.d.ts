/** カスタム CSS の最大許容長（文字数） */
export declare const MAX_CUSTOM_CSS_LENGTH: number;

/** `sanitizeCustomCss` のオプション */
export interface SanitizeCssOptions {
  maxLength?: number;
  allowHttpsUrls?: boolean;
  allowSafeDataImages?: boolean;
}

/** `inspectCustomCss` の診断結果 */
export interface SanitizeCssReport {
  css: string;
  truncated: boolean;
  blockedReasons: string[];
}

/** CSS コメント（未閉じコメント含む）を反復除去する */
export declare function stripCssComments(css: string): string;

/** CSS エスケープシーケンス（行継続・16進・単文字）を復号する */
export declare function decodeCssEscapes(css: string): string;

/** CSS カスタムプロパティ名が安全な形式か検証する */
export declare function isValidCssTokenName(name: string): boolean;

/** CSS カスタムプロパティ値からインジェクション構文を遮断して検証する */
export declare function sanitizeCssTokenValue(
  rawValue: string | undefined,
): string | null;

/** HTML `<script>` 要素内へ埋め込む JSON 文字列を安全にエスケープする */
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
