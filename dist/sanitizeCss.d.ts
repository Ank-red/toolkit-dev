/** カスタム CSS の最大許容長（文字数） */
export declare const MAX_CUSTOM_CSS_LENGTH: number;

/** `sanitizeCustomCss` のオプション */
export interface SanitizeCssOptions {
  maxLength?: number;
  allowHttpsUrls?: boolean;
}

/** `inspectCustomCss` の診断結果 */
export interface SanitizeCssReport {
  css: string;
  truncated: boolean;
  blockedReasons: string[];
}

/** CSS コメントを安全に除去する */
export declare function stripCssComments(css: string): string;

/** CSS エスケープシーケンスを復号する */
export declare function decodeCssEscapes(css: string): string;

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
