#!/usr/bin/env bun
/**
 * Node.js / Bun 互換 ESM サブパス出力ビルダー (`dist/vite.js`, `dist/readme.js` + `.d.ts`)
 *
 * Node.js 環境（Vite 設定ローダー・VS Code 拡張・GitHub Actions 等）から
 * `node_modules/@ankred/toolkit-dev` 配下を直接読み込む際の
 * `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` を防ぐため、 `src/vite.ts` および
 * `src/readme.ts` を純粋 ESM `.js` + 型定義 `.d.ts` へ生成する。
 */

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { compareAscii } from "./configSort.ts";
import { verifyDistExportsSync } from "./packageVerify.ts";

/** `buildNodeCompatibleExports` の実行オプション */
export interface BuildExportsOptions {
  /** `dist/` ディレクトリへ書き出すか（既定: `true`、`false` 時は一時領域でビルドしメモリ返却） */
  write?: boolean;
  /** 生成後に `bun fmt` で整形するか（既定: `true`） */
  format?: boolean;
}

const README_DTS = `/** 抽出された見出し目次項目 */
export interface ReadmeTocItem {
  level: 1 | 2 | 3 | 4;
  id: string;
  text: string;
}

/** Markdown 変換結果 */
export interface RenderedReadmeResult {
  title: string;
  html: string;
  toc: ReadmeTocItem[];
}

/** \`renderSafeReadmeMarkdown\` のオプション */
export interface RenderReadmeOptions {
  /** 相対画像パスを解決するためのベース URL（\`https://\` / \`http://\` または \`/\` 始まり） */
  imageBaseUrl?: string;
  /** 相対ドキュメントリンクを解決するためのベース URL（\`https://\` / \`http://\` または \`/\` 始まり） */
  linkBaseUrl?: string;
  /** 出力 HTML の最小見出しレベル（例: \`2\` を指定すると \`#\` → \`<h2>\` へシフトする、既定: \`1\`） */
  minHeadingLevel?: 1 | 2 | 3 | 4;
}

/** \`loadAndRenderAppReadme\` のオプション */
export interface LoadAppReadmeOptions extends RenderReadmeOptions {
  /** 基準ディレクトリ（既定: \`process.cwd()\`） */
  cwd?: string;
  /** 読み込む README の相対ファイルパス（既定: \`"README.md"\`） */
  readmeFile?: string;
}

/** \`sanitizeReadmeUrl\` のオプション */
export interface SanitizeReadmeUrlOptions {
  /** 相対パス（\`./README/img/...\` 等）を許可するか（既定: \`true\`） */
  allowRelative?: boolean;
  /** 相対パス解決用のベース URL（\`https://\` / \`http://\` または \`/\` 始まり） */
  imageBaseUrl?: string;
}

/** README 内のリンク・画像 URL を厳格にサニタイズし、危険な URL は \`null\` を返す */
export declare function sanitizeReadmeUrl(
  rawUrl: string,
  options?: SanitizeReadmeUrlOptions,
): string | null;

/** Markdown 文字列を XSS 遮断付きの安全な HTML 断片と目次（TOC）へ変換する */
export declare function renderSafeReadmeMarkdown(
  markdown: string,
  options?: RenderReadmeOptions,
): RenderedReadmeResult;

/** 指定ディレクトリ配下の \`README.md\` を安全に読み込み、HTML と TOC へ変換する */
export declare function loadAndRenderAppReadme(
  options?: LoadAppReadmeOptions,
): RenderedReadmeResult;
`;

const MARKDOWN_DTS = `/** 抽出された見出し目次項目 */
export interface ReadmeTocItem {
  level: 1 | 2 | 3 | 4;
  id: string;
  text: string;
}

/** Markdown 変換結果 */
export interface RenderedReadmeResult {
  title: string;
  html: string;
  toc: ReadmeTocItem[];
}

/** \`renderSafeReadmeMarkdown\` のオプション */
export interface RenderReadmeOptions {
  /** 相対画像パスを解決するためのベース URL（\`https://\` / \`http://\` または \`/\` 始まり） */
  imageBaseUrl?: string;
  /** 相対ドキュメントリンクを解決するためのベース URL（\`https://\` / \`http://\` または \`/\` 始まり） */
  linkBaseUrl?: string;
  /** 出力 HTML の最小見出しレベル（例: \`2\` を指定すると \`#\` → \`<h2>\` へシフトする、既定: \`1\`） */
  minHeadingLevel?: 1 | 2 | 3 | 4;
}

/** \`sanitizeReadmeUrl\` のオプション */
export interface SanitizeReadmeUrlOptions {
  /** 相対パス（\`./README/img/...\` 等）を許可するか（既定: \`true\`） */
  allowRelative?: boolean;
  /** 相対パス解決用のベース URL（\`https://\` / \`http://\` または \`/\` 始まり） */
  imageBaseUrl?: string;
}

/** HTML 特殊文字をエスケープする */
export declare function escapeHtml(text: string): string;

/** README 内のリンク・画像 URL を厳格にサニタイズし、危険な URL は \`null\` を返す */
export declare function sanitizeReadmeUrl(
  rawUrl: string,
  options?: SanitizeReadmeUrlOptions,
): string | null;

/** Markdown 文字列を XSS 遮断付きの安全な HTML 断片と目次（TOC）へ変換する */
export declare function renderSafeReadmeMarkdown(
  markdown: string,
  options?: RenderReadmeOptions,
): RenderedReadmeResult;
`;

const VITE_DTS = `/** 正規化済みアプリメタ情報 */
export interface AppMeta {
  APP_TITLE: string;
  APP_VERSION: string;
  APP_HOMEPAGE: string;
  APP_DESCRIPTION: string;
  APP_AUTHOR_NAME: string;
  APP_AUTHOR_URL: string;
  APP_REPOSITORY_URL: string;
  APP_REPOSITORY_NAME: string;
  APP_LICENSE: string;
}

/** \`createAppDefines\` の入力オプション */
export interface CreateAppDefinesOptions {
  packageJson: Record<string, unknown>;
  /** Git 履歴および README の参照ディレクトリ（既定: \`process.cwd()\`） */
  cwd?: string;
  /** \`__APP_CHANGELOG__\` を自動注入するか（既定: \`false\`） */
  includeChangelog?: boolean;
  /** \`__APP_CHANGELOG__\` の出力形式（\`"releases"\`: タグ単位配列 / \`"flat"\`: フラット配列） */
  changelogFormat?: "releases" | "flat";
  /** 変更履歴として読み込む最大コミット数（既定: 120） */
  changelogLimit?: number;
  /** 未リリースコミットを含めるか（既定: \`true\`） */
  includeUnreleased?: boolean;
  /** プレリリースタグをリリース区切りに含めるか（既定: \`true\`） */
  includePrereleaseTags?: boolean;
  /** \`__APP_README_HTML__\` と \`__APP_README_TOC__\` を自動注入するか（既定: \`false\`） */
  includeReadme?: boolean;
  /** 読み込む README の相対ファイルパス（既定: \`"README.md"\`） */
  readmeFile?: string;
  /** README 内相対画像のベース URL（\`https://\` / \`http://\` または \`/\` 始まり） */
  readmeImageBaseUrl?: string;
  /** README 内相対ドキュメントリンクのベース URL（\`https://\` / \`http://\` または \`/\` 始まり） */
  readmeLinkBaseUrl?: string;
  /** \`readmeLinkBaseUrl\` 未指定時にリポジトリ URL の \`/blob/<branch>\` へ相対リンクを書き換えるか（既定: \`false\`） */
  rewriteReadmeRelativeLinks?: boolean;
  /** \`rewriteReadmeRelativeLinks\` 有効時に用いるブランチ名（既定: \`"prime"\`） */
  readmeLinkBranch?: string;
  /** 任意のメタ情報上書き */
  overrides?: Partial<AppMeta>;
}

/** \`readmeAssetsPlugin\` の設定オプション */
export interface ReadmeAssetsPluginOptions {
  /** プロジェクトルートディレクトリ（既定: \`process.cwd()\`） */
  rootDir?: string;
  /** 画像配信 URL 接頭辞（既定: \`"/README/img/"\`） */
  urlPrefix?: string;
}

/** Lightning CSS 互換ブラウザターゲット定義（24bit シフト済み SemVer 整数） */
export interface LightningCssBrowserTargets {
  chrome?: number;
  edge?: number;
  firefox?: number;
  safari?: number;
  ios_saf?: number;
  android?: number;
}

/** \`createStandardCssConfig\` / \`ankredCssPlugin\` の設定オプション */
export interface StandardCssConfigOptions {
  /** 個別に上書きするブラウザターゲット（未指定時は \`ANKRED_LIGHTNINGCSS_TARGETS\`） */
  targets?: LightningCssBrowserTargets;
  /** 非標準ベンダー構文混在時にエラー回復を有効にするか */
  errorRecovery?: boolean;
  /** BeerCSS CSS から未使用フォントと外部 CDN フォールバックを自動除去するか（既定: \`true\`） */
  sanitizeBeerCss?: boolean;
}

/** Vite \`css\` 設定へそのまま渡せる Lightning CSS 標準設定 */
export interface StandardCssConfig {
  transformer: "lightningcss";
  lightningcss: {
    targets: LightningCssBrowserTargets;
    errorRecovery?: boolean;
  };
}

/** Vite プラグインとの構造的互換型（\`vite\` へのランタイム依存を回避） */
export interface ViteCompatiblePlugin {
  name: string;
  enforce?: "pre" | "post";
  config?: (userConfig: Record<string, unknown>) => Record<string, unknown>;
  transform?: (
    code: string,
    id: string,
  ) => { code: string; map: null } | null;
  configureServer?: (server: {
    middlewares: {
      use: (
        handler: (
          req: { url?: string },
          res: {
            statusCode: number;
            setHeader: (k: string, v: string) => void;
            end: (body: Uint8Array) => void;
          },
          next: () => void,
        ) => void,
      ) => void;
    };
  }) => void;
  configurePreviewServer?: (server: {
    middlewares: {
      use: (
        handler: (
          req: { url?: string },
          res: {
            statusCode: number;
            setHeader: (k: string, v: string) => void;
            end: (body: Uint8Array) => void;
          },
          next: () => void,
        ) => void,
      ) => void;
    };
  }) => void;
  generateBundle?: (this: {
    emitFile: (file: {
      type: "asset";
      fileName: string;
      source: Uint8Array;
    }) => void;
  }) => void;
  transformIndexHtml?: (html: string) => string;
}

/** \`appHtmlPlaceholdersPlugin\` の入力オプション */
export interface AppHtmlPlaceholdersOptions {
  /** メタ情報の抽出元 \`package.json\`（\`meta\` 未指定時に使用） */
  packageJson?: Record<string, unknown>;
  /** 抽出済みまたは手動構成のアプリメタ情報 */
  meta?: AppMeta;
  /** 追加・上書きするプレースホルダ置換マップ（値は自動 HTML エスケープ） */
  replacements?: Readonly<Record<string, string>>;
}

/** リポジトリ URL 表記を標準 HTTPS URL へ正規化する */
export declare function normalizeRepositoryUrl(rawRepoUrl: string): string;

/** \`package.json\` から ANKRED 標準のアプリメタ情報を安全に抽出・正規化する */
export declare function extractAppMeta(
  packageJson: Record<string, unknown>,
  overrides?: Partial<AppMeta>,
): AppMeta;

/** Vite の \`define\` オプションへそのまま展開できる \`__APP_*__\` 定数マップを生成する */
export declare function createAppDefines(
  options: CreateAppDefinesOptions,
): Record<string, string>;

/** \`README/img/\` 配下の画像アセットを開発・プレビューサーバー配信およびビルド出力へ同梱する Vite プラグイン */
export declare function readmeAssetsPlugin(
  options?: string | ReadmeAssetsPluginOptions,
): ViteCompatiblePlugin;

/** HTML テキスト・属性値向けに特殊文字をエスケープする */
export declare function escapeHtmlText(value: string): string;

/** \`index.html\` 内の \`{APP_*}\` プレースホルダを HTML エスケープ済みメタ情報で安全に置換する Vite プラグイン */
export declare function appHtmlPlaceholdersPlugin(
  options: AppHtmlPlaceholdersOptions,
): ViteCompatiblePlugin;

/** メジャー・マイナー・パッチ番号を Lightning CSS \`targets\` 形式の 24bit 整数へ変換する */
export declare function encodeLightningCssVersion(
  major: number,
  minor?: number,
  patch?: number,
): number;

/** ANKRED 標準の Lightning CSS ブラウザターゲット（WebView2 / Linux WebKitGTK / Safari PWA / 最新ブラウザ） */
export declare const ANKRED_LIGHTNINGCSS_TARGETS: Readonly<LightningCssBrowserTargets>;

/** Vite 8 標準組み込みの Lightning CSS による自動ベンダープレフィックス付与・構文降格設定を生成する */
export declare function createStandardCssConfig(
  options?: StandardCssConfigOptions,
): StandardCssConfig;

/** BeerCSS CSS 文字列から未使用の \`@font-face\` と CDN フォールバック URL を取り除く */
export declare function sanitizeBeerCssFonts(css: string): string;

/** \`beercss/dist/cdn/beer(.min).css\` に対して事前フォント整理を適用する Vite プラグイン */
export declare function beerCssFontSanitizerPlugin(): ViteCompatiblePlugin;

/** Vite 設定へ Lightning CSS 自動プレフィックス変換・CSS 圧縮・BeerCSS 外部フォント除去を既定注入するプラグイン */
export declare function ankredCssPlugin(
  options?: StandardCssConfigOptions,
): ViteCompatiblePlugin;
`;

const ENV_DTS = `/** コミット変更履歴の分類カテゴリ */
type AppChangelogCategory = "add" | "change" | "fix" | "remove" | "other";

/** 1 コミット分の変更履歴レコード */
interface AppChangelogCommitEntry {
  hash: string;
  date: string;
  category: AppChangelogCategory;
  message: string;
  summary: string;
}

/** タグ単位でまとめた変更履歴リリース */
interface AppChangelogRelease {
  version: string;
  date: string;
  commits: AppChangelogCommitEntry[];
}

/** フラット配列形式の変更履歴エントリ（\`changelogFormat: "flat"\` 用） */
interface AppFlatCommitEntry {
  hash: string;
  date: string;
  subject: string;
  versionTag?: string;
}

/** README から抽出された見出し目次項目 */
interface AppReadmeTocItem {
  level: 1 | 2 | 3 | 4;
  id: string;
  text: string;
}

/**
 * アプリごとの注入定数型オーバーライド用インターフェース
 *
 * \`changelogFormat: "flat"\` を使用する場合は \`changelog: AppFlatCommitEntry[]\` を宣言して上書きできる。
 */
interface AnkredAppEnvOverrides {}

declare const __APP_TITLE__: string;
declare const __APP_VERSION__: string;
declare const __APP_HOMEPAGE__: string;
declare const __APP_DESCRIPTION__: string;
declare const __APP_AUTHOR_NAME__: string;
declare const __APP_AUTHOR_URL__: string;
declare const __APP_REPOSITORY_URL__: string;
declare const __APP_REPOSITORY_NAME__: string;
declare const __APP_LICENSE__: string;
declare const __APP_CHANGELOG__: AnkredAppEnvOverrides extends {
  changelog: infer T;
}
  ? T
  : AppChangelogRelease[];
declare const __APP_README_HTML__: string;
declare const __APP_README_TOC__: AppReadmeTocItem[];
`;

const SECURITY_DTS = `/** プロトタイプ汚染を引き起こす危険なオブジェクトキー集合 */
export declare const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string>;

/** 値がプロトタイプ汚染キーを含まない安全なプレーンレコードかどうかを判定する */
export declare function isSafePlainRecord(
  value: unknown,
): value is Record<string, unknown>;

/** 外部由来 URL が安全な \`http:\` / \`https:\` URL か検証し、正規化済み URL 文字列を返す */
export declare function sanitizeExternalHttpUrl(
  rawUrl: unknown,
): string | undefined;

/** IPv4 アドレスの 4 オクテットが禁止帯域かどうかを判定する */
export declare function isDisallowedIpv4Octets(
  octets: [number, number, number, number],
): boolean;

/** IPv6 アドレスが禁止帯域かどうかを判定する */
export declare function isDisallowedIpv6(address: string): boolean;

/** 外部通信先のホスト名が禁止宛先かどうかを判定する */
export declare function isDisallowedRemoteHost(hostname: string): boolean;

/** リモートサービス URL を検証し、\`https://host\` 形式のオリジン文字列へ正規化する */
export declare function normalizeSecureRemoteOrigin(
  endpoint: string,
  serviceLabel?: string,
): string;
`;

const CRYPTO_DTS = `/** PBKDF2-HMAC-SHA-256 の既定反復回数 */
export declare const DEFAULT_PBKDF2_ITERATIONS: number;

/** AES-256-GCM の既定 IV バイト長（96 bit） */
export declare const AES_GCM_IV_LENGTH: number;

/** PBKDF2 既定ソルトバイト長（128 bit） */
export declare const DEFAULT_PBKDF2_SALT_LENGTH: number;

/** PBKDF2 鍵導出オプション */
export interface Pbkdf2DeriveOptions {
  iterations?: number;
  lengthBits?: 128 | 192 | 256;
}

/** AES-256-GCM 暗号化結果ペイロード（Base64URL エンコード文字列） */
export interface AesGcmEncryptedPayload {
  alg: "A256GCM";
  iv: string;
  ciphertext: string;
  salt?: string;
  iterations?: number;
}

/** AES-256-GCM 暗号化・復号オプション */
export interface AesGcmOptions {
  additionalData?: Uint8Array;
  iterations?: number;
}

/** バイト列を標準 Base64 文字列へエンコードする */
export declare function bytesToBase64(bytes: Uint8Array): string;

/** 標準 Base64 文字列をバイト列へデコードする */
export declare function base64ToBytes(base64: string): Uint8Array;

/** バイト列を Base64URL（パディングなし）文字列へエンコードする */
export declare function bytesToBase64Url(bytes: Uint8Array): string;

/** Base64URL 文字列をバイト列へデコードする */
export declare function base64UrlToBytes(base64Url: string): Uint8Array;

/** 2 つの文字列またはバイト列を定数時間で比較する */
export declare function constantTimeEqual(
  a: string | Uint8Array,
  b: string | Uint8Array,
): boolean;

/** PBKDF2-HMAC-SHA-256 を用いてパスワードとソルトから AES-GCM 用の CryptoKey を導出する */
export declare function derivePbkdf2Key(
  password: string,
  salt: Uint8Array,
  options?: Pbkdf2DeriveOptions,
): Promise<CryptoKey>;

/** PBKDF2-HMAC-SHA-256 を用いてパスワードから生のバイト列を導出する */
export declare function derivePbkdf2Bytes(
  password: string,
  salt: Uint8Array,
  options?: Pbkdf2DeriveOptions,
): Promise<Uint8Array>;

/** AES-256-GCM で文字列またはバイト列を暗号化する */
export declare function encryptAesGcm(
  plaintext: string | Uint8Array,
  keyOrPassword: CryptoKey | string,
  options?: AesGcmOptions,
): Promise<AesGcmEncryptedPayload>;

/** AES-256-GCM ペイロードを復号してバイト列を返す */
export declare function decryptAesGcmBytes(
  payload: AesGcmEncryptedPayload,
  keyOrPassword: CryptoKey | string,
  options?: AesGcmOptions,
): Promise<Uint8Array>;

/** AES-256-GCM ペイロードを復号して UTF-8 文字列を返す */
export declare function decryptAesGcmText(
  payload: AesGcmEncryptedPayload,
  keyOrPassword: CryptoKey | string,
  options?: AesGcmOptions,
): Promise<string>;
`;

const SANITIZE_CSS_DTS = `/** カスタム CSS の最大許容長（文字数） */
export declare const MAX_CUSTOM_CSS_LENGTH: number;

/** \`sanitizeCustomCss\` のオプション */
export interface SanitizeCssOptions {
  maxLength?: number;
  allowHttpsUrls?: boolean;
  allowSafeDataImages?: boolean;
}

/** \`inspectCustomCss\` の診断結果 */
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

/** HTML \`<script>\` 要素内へ埋め込む JSON 文字列を安全にエスケープする */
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
`;

const CONTRACT_DTS = `declare const BRAND_SYMBOL: unique symbol;

/** 同型のプリミティブ値（各種 ID 等）の取り違えを防ぐ公称 Branded 型 */
export type Brand<T, TLabel extends string> = T & {
  readonly [BRAND_SYMBOL]: TLabel;
};

/** エラー発生層の 1 文字識別子（F: UI/View, S: State, C: Core, I: IO/IPC/Storage, W: Worker/Backend） */
export type AnkErrorLayer = "F" | "S" | "C" | "I" | "W";

/** エラー原因の標準分類コード */
export type AnkErrorReason =
  | "EMPTY"
  | "RANGE"
  | "FORMAT"
  | "CONFLICT"
  | "AUTH"
  | "IO"
  | "UNEXPECTED";

/** ドメイン識別子中のハイフンをアンダースコアへ正規化してアッパーケース化する型 */
export type NormalizeErrorDomain<TDomain extends string> =
  TDomain extends \`\${infer THead}-\${infer TTail}\`
    ? \`\${Uppercase<THead>}_\${NormalizeErrorDomain<TTail>}\`
    : Uppercase<TDomain>;

/** 標準構造化エラーコード（例: \`"C_IMPORT_FORMAT"\` / \`"I_STORAGE_IO"\` / \`"S_PIN_AUTH"\`） */
export type AnkErrorCode<TDomain extends string = string> =
  \`\${AnkErrorLayer}_\${NormalizeErrorDomain<TDomain>}_\${AnkErrorReason}\`;

/** 1 件以上の要素を保証する非空読み取り専用配列型 */
export type NonEmptyArray<T> = readonly [T, ...T[]];

/** 単一の構造化エラー・バリデーション指摘項目 */
export interface AnkIssue<TField extends string = string> {
  readonly code: AnkErrorCode;
  readonly message: string;
  readonly field?: TField;
}

/** \`buildErrorCode\` の入力オプション */
export interface BuildErrorCodeOptions<TDomain extends string = string> {
  readonly layer?: AnkErrorLayer;
  readonly domain: TDomain;
  readonly reason: AnkErrorReason;
}

/** 成功を表す Result バリアント */
export interface AnkOk<T> {
  readonly ok: true;
  readonly value: T;
}

/** 失敗（1 件以上の構造化エラー保持）を表す Result バリアント */
export interface AnkErr<TField extends string = string> {
  readonly ok: false;
  readonly issues: NonEmptyArray<AnkIssue<TField>>;
}

/** 成功値または非空の構造化エラー配列を保持する Discriminated Union */
export type AnkResult<T, TField extends string = string> =
  | AnkOk<T>
  | AnkErr<TField>;

/** 検証済みの値へ公称 Branded 型ラベルを付与する */
export declare function brand<T, TLabel extends string>(
  value: T,
): Brand<T, TLabel>;

/** 発生層・ドメイン・原因分類から正規化された \`AnkErrorCode\` を組み立てる */
export declare function buildErrorCode<TDomain extends string>(
  options: BuildErrorCodeOptions<TDomain>,
): AnkErrorCode<TDomain>;

/** 単一の \`AnkIssue\` オブジェクトを生成する */
export declare function createIssue<TField extends string = string>(
  issue: AnkIssue<TField>,
): AnkIssue<TField>;

/** 成功結果（\`AnkOk<T>\`）を生成する */
export declare function ok<T>(value: T): AnkOk<T>;

/** 1 件または複数件の \`AnkIssue\` から失敗結果（\`AnkErr\`）を生成する */
export declare function err<TField extends string = string>(
  issueOrIssues: AnkIssue<TField> | readonly AnkIssue<TField>[],
): AnkErr<TField>;

/** 成功時のみ値を変換し、失敗時は保持しているエラー一覧をそのまま伝播する */
export declare function mapResult<T, U, TField extends string = string>(
  result: AnkResult<T, TField>,
  mapper: (value: T) => U,
): AnkResult<U, TField>;

/** 成功時は内部値を返し、失敗時は指定したフォールバック値を返す */
export declare function unwrapOr<T, TField extends string = string>(
  result: AnkResult<T, TField>,
  fallback: T,
): T;

/** 複数項目のバリデーション指摘を途中で打ち切らず全件蓄積して \`AnkResult\` へ変換するコレクター */
export declare class IssueCollector<TField extends string = string> {
  get hasIssues(): boolean;
  get items(): readonly AnkIssue<TField>[];
  add(issue: AnkIssue<TField>): this;
  addAll(issues: readonly AnkIssue<TField>[]): this;
  absorb<T>(result: AnkResult<T, TField>): T | undefined;
  toResult<T>(buildValue: () => T): AnkResult<T, TField>;
}
`;

const SCHEMA_DTS = `import type {
  AnkErrorLayer,
  AnkErrorReason,
  AnkResult,
} from "./contract.js";

/** スキーマ検証実行時のコンテキスト設定 */
export interface SchemaParseOptions {
  readonly layer?: AnkErrorLayer;
  readonly domain?: string;
  readonly path?: string;
}

/** スキーマ実行時の解決済みコンテキスト */
export interface SchemaContext {
  readonly layer: AnkErrorLayer;
  readonly domain: string;
  readonly path: string | undefined;
}

/** 宣言的スキーマの共通インターフェース */
export interface Schema<T> {
  parse(input: unknown, options?: SchemaParseOptions): AnkResult<T>;
  parseOrThrow(input: unknown, options?: SchemaParseOptions): T;
  is(input: unknown): input is T;
}

/** \`Schema<T>\` から静的 TypeScript 型 \`T\` を抽出するユーティリティ型 */
export type InferSchema<TSchema extends Schema<unknown>> =
  TSchema extends Schema<infer T> ? T : never;

/** \`s.string\` の制約・正規化オプション */
export interface StringSchemaOptions {
  readonly trim?: boolean;
  readonly nonEmpty?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: RegExp;
  readonly label?: string;
}

/** \`s.number\` の制約・正規化オプション */
export interface NumberSchemaOptions {
  readonly integer?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly clamp?: boolean;
  readonly label?: string;
}

/** \`s.array\` の制約・正規化オプション */
export interface ArraySchemaOptions {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly truncate?: boolean;
  readonly label?: string;
}

/** \`s.object\` の検証オプション */
export interface ObjectSchemaOptions {
  readonly strict?: boolean;
  readonly label?: string;
}

/** \`s.refine\` の追加制約定義 */
export interface RefineRule<T> {
  readonly check: (value: T) => boolean;
  readonly message: string;
  readonly reason?: AnkErrorReason;
  readonly field?: string;
}

type OptionalKeys<TShape extends Record<string, Schema<unknown>>> = {
  [K in keyof TShape]: undefined extends InferSchema<TShape[K]> ? K : never;
}[keyof TShape];

type RequiredKeys<TShape extends Record<string, Schema<unknown>>> = Exclude<
  keyof TShape,
  OptionalKeys<TShape>
>;

/** オブジェクトスキーマ形状から導出される出力レコード型（省略可能キーを自動判別） */
export type InferObjectShape<TShape extends Record<string, Schema<unknown>>> = {
  [K in RequiredKeys<TShape>]: InferSchema<TShape[K]>;
} & {
  [K in OptionalKeys<TShape>]?: InferSchema<TShape[K]>;
};

/** 検証関数から共通メソッドを備えた \`Schema<T>\` を構築する */
export declare function createSchema<T>(
  runner: (input: unknown, ctx: SchemaContext) => AnkResult<T>,
): Schema<T>;

/** 任意の値をそのまま通すスキーマ */
export declare function unknownSchema(): Schema<unknown>;

/** 文字列の型・長さ・文字種・前後空白トリムを宣言するスキーマ */
export declare function stringSchema(
  options?: StringSchemaOptions,
): Schema<string>;

/** 有限数値の型・整数制約・最小／最大範囲（またはクランプ正規化）を宣言するスキーマ */
export declare function numberSchema(
  options?: NumberSchemaOptions,
): Schema<number>;

/** 真偽値を検証するスキーマ */
export declare function booleanSchema(options?: {
  readonly label?: string;
}): Schema<boolean>;

/** 単一のリテラル値との厳密一致を検証するスキーマ */
export declare function literalSchema<
  const T extends string | number | boolean | null,
>(expected: T): Schema<T>;

/** 許可された文字列リテラル集合のいずれかであることを検証するスキーマ */
export declare function enumSchema<
  const TValues extends readonly [string, ...string[]],
>(
  values: TValues,
  options?: { readonly label?: string },
): Schema<TValues[number]>;

/** 配列および全要素の検証・件数上限（または切り詰め）を宣言するスキーマ */
export declare function arraySchema<T>(
  itemSchema: Schema<T>,
  options?: ArraySchemaOptions,
): Schema<T[]>;

/** プロトタイプ汚染キーを遮断しつつ任意キーの辞書レコードを検証するスキーマ */
export declare function recordSchema<V>(
  valueSchema: Schema<V>,
  options?: { readonly maxEntries?: number; readonly label?: string },
): Schema<Record<string, V>>;

/** 構造化オブジェクトの形状を宣言し、プロトタイプ汚染防御と全フィールド一括エラー収集を行うスキーマ */
export declare function objectSchema<
  TShape extends Record<string, Schema<unknown>>,
>(
  shape: TShape,
  options?: ObjectSchemaOptions,
): Schema<InferObjectShape<TShape>>;

/** \`undefined\` を許容するオプショナルラッパースキーマ */
export declare function optionalSchema<T>(
  inner: Schema<T>,
): Schema<T | undefined>;

/** \`null\` を許容する Nullable ラッパースキーマ */
export declare function nullableSchema<T>(inner: Schema<T>): Schema<T | null>;

/** \`undefined\` の場合に既定値を補完して検証済み値を返すスキーマ */
export declare function withDefaultSchema<T>(
  inner: Schema<T>,
  defaultValue: T,
): Schema<T>;

/** 複数の候補スキーマのいずれかに合致することを検証する Union スキーマ */
export declare function unionSchema<
  const TSchemas extends readonly [Schema<unknown>, ...Schema<unknown>[]],
>(
  schemas: TSchemas,
  options?: { readonly label?: string },
): Schema<InferSchema<TSchemas[number]>>;

/** 検証通過後の値に対してクロスフィールド不変条件などの追加検証を付与するスキーマ */
export declare function refineSchema<T>(
  inner: Schema<T>,
  rule: RefineRule<T>,
): Schema<T>;

/** 検証通過後の値を別の型へ変換するスキーマ */
export declare function transformSchema<TIn, TOut>(
  inner: Schema<TIn>,
  mapper: (value: TIn) => TOut,
): Schema<TOut>;

/** 宣言的スキーマ定義のための名前空間ビルダー */
export declare const s: {
  readonly unknown: typeof unknownSchema;
  readonly string: typeof stringSchema;
  readonly number: typeof numberSchema;
  readonly boolean: typeof booleanSchema;
  readonly literal: typeof literalSchema;
  readonly enum: typeof enumSchema;
  readonly array: typeof arraySchema;
  readonly record: typeof recordSchema;
  readonly object: typeof objectSchema;
  readonly optional: typeof optionalSchema;
  readonly nullable: typeof nullableSchema;
  readonly withDefault: typeof withDefaultSchema;
  readonly union: typeof unionSchema;
  readonly refine: typeof refineSchema;
  readonly transform: typeof transformSchema;
};
`;

/** 出力対象のファイル名一覧 */
export const EXPORT_ARTIFACT_FILES = [
  "vite.js",
  "vite.d.ts",
  "readme.js",
  "readme.d.ts",
  "markdown.js",
  "markdown.d.ts",
  "security.js",
  "security.d.ts",
  "crypto.js",
  "crypto.d.ts",
  "sanitizeCss.js",
  "sanitizeCss.d.ts",
  "contract.js",
  "contract.d.ts",
  "schema.js",
  "schema.d.ts",
  "env.d.ts",
] as const;

function collectExportedSymbolNames(code: string): string[] {
  const names = new Set<string>();
  const declRe =
    /^export\s+(?:declare\s+)?(?:async\s+|abstract\s+)?(?:interface|type|class|function|const|let|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
  for (const match of code.matchAll(declRe)) {
    if (match[1]) names.add(match[1]);
  }
  const listRe = /^export\s+(?:type\s+)?\{([^}]+)\}/gm;
  for (const match of code.matchAll(listRe)) {
    const body = match[1] ?? "";
    for (const part of body.split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const asParts = cleaned.split(/\s+as\s+/);
      const exportedName = (asParts[1] ?? asParts[0] ?? "").trim();
      if (exportedName) names.add(exportedName);
    }
  }
  return [...names].sort(compareAscii);
}

function assertDtsExportParity(
  rootDir: string,
  targetDir: string,
  pairs: ReadonlyArray<{ readonly srcName: string; readonly dtsName: string }>,
): void {
  for (const pair of pairs) {
    const srcCode = readFileSync(
      path.resolve(rootDir, "src", pair.srcName),
      "utf8",
    );
    const dtsCode = readFileSync(path.resolve(targetDir, pair.dtsName), "utf8");
    const srcSymbols = collectExportedSymbolNames(srcCode);
    const dtsSymbols = collectExportedSymbolNames(dtsCode);
    const missingInDts = srcSymbols.filter((s) => !dtsSymbols.includes(s));
    const extraInDts = dtsSymbols.filter((s) => !srcSymbols.includes(s));
    if (missingInDts.length > 0 || extraInDts.length > 0) {
      throw new Error(
        `型定義 ${pair.dtsName} と src/${pair.srcName} の公開シンボルが一致しません (不足: [${missingInDts.join(", ")}], 余剰: [${extraInDts.join(", ")}])`,
      );
    }
  }
}

function normalizeBuiltSource(source: string): string {
  // Windows と Linux CI・任意 cwd 間で Bun.build のソースコメントに差分が出ないよう統一
  return source
    .replace(/\r\n/g, "\n")
    .replace(
      /^\/\/\s+.*(?:[\\/]|^)src[\\/]([A-Za-z0-9_.-]+\.ts)$/gm,
      (_m, fileName: string) => `// src/${fileName}`,
    );
}

function assertNodeSafeBundle(fileName: string, content: string): void {
  if (/\bBun\./.test(content)) {
    throw new Error(
      `生成された ${fileName} に Bun グローバル参照が残っています`,
    );
  }
  if (/\bfrom\s+["'][^"']+\.ts["']/.test(content)) {
    throw new Error(`生成された ${fileName} に .ts import が残っています`);
  }
}

/** `src/vite.ts` と `src/readme.ts` から Node/Bun 互換の ESM `.js` + `.d.ts` を生成する */
export async function buildNodeCompatibleExports(
  rootDir: string = path.resolve(import.meta.dir, ".."),
  options: BuildExportsOptions = {},
): Promise<Record<string, string>> {
  const root = path.resolve(rootDir);
  const shouldWrite = options.write ?? true;
  const shouldFormat = options.format ?? true;

  // ルート bunfig.toml の dist*/** 除外を受けないよう、常に一時領域で生成・整形し、成功時のみ dist/ へ反映する
  const targetDir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-exports-"));

  try {
    mkdirSync(targetDir, { recursive: true });

    const buildResult = await Bun.build({
      entrypoints: [
        path.resolve(root, "src", "vite.ts"),
        path.resolve(root, "src", "readme.ts"),
        path.resolve(root, "src", "markdown.ts"),
        path.resolve(root, "src", "security.ts"),
        path.resolve(root, "src", "crypto.ts"),
        path.resolve(root, "src", "sanitizeCss.ts"),
        path.resolve(root, "src", "contract.ts"),
        path.resolve(root, "src", "schema.ts"),
      ],
      outdir: targetDir,
      target: "node",
      format: "esm",
      minify: false,
      sourcemap: "none",
    });

    if (!buildResult.success) {
      const detail = buildResult.logs.map((l) => l.message).join("\n");
      throw new Error(`ESM エクスポートのビルドに失敗しました:\n${detail}`);
    }

    for (const jsName of [
      "vite.js",
      "readme.js",
      "markdown.js",
      "security.js",
      "crypto.js",
      "sanitizeCss.js",
      "contract.js",
      "schema.js",
    ] as const) {
      const jsPath = path.resolve(targetDir, jsName);
      const normalized = normalizeBuiltSource(readFileSync(jsPath, "utf8"));
      assertNodeSafeBundle(jsName, normalized);
      if (
        jsName === "markdown.js" &&
        /\bnode:(?:fs|path|child_process)\b/.test(normalized)
      ) {
        throw new Error(
          "生成された markdown.js に Node 専用組み込みモジュール依存が含まれています",
        );
      }
      writeFileSync(jsPath, normalized, "utf8");
    }

    writeFileSync(path.resolve(targetDir, "vite.d.ts"), VITE_DTS, "utf8");
    writeFileSync(path.resolve(targetDir, "readme.d.ts"), README_DTS, "utf8");
    writeFileSync(
      path.resolve(targetDir, "markdown.d.ts"),
      MARKDOWN_DTS,
      "utf8",
    );
    writeFileSync(
      path.resolve(targetDir, "security.d.ts"),
      SECURITY_DTS,
      "utf8",
    );
    writeFileSync(path.resolve(targetDir, "crypto.d.ts"), CRYPTO_DTS, "utf8");
    writeFileSync(
      path.resolve(targetDir, "sanitizeCss.d.ts"),
      SANITIZE_CSS_DTS,
      "utf8",
    );
    writeFileSync(
      path.resolve(targetDir, "contract.d.ts"),
      CONTRACT_DTS,
      "utf8",
    );
    writeFileSync(path.resolve(targetDir, "schema.d.ts"), SCHEMA_DTS, "utf8");
    writeFileSync(path.resolve(targetDir, "env.d.ts"), ENV_DTS, "utf8");

    assertDtsExportParity(root, targetDir, [
      { srcName: "vite.ts", dtsName: "vite.d.ts" },
      { srcName: "readme.ts", dtsName: "readme.d.ts" },
      { srcName: "markdown.ts", dtsName: "markdown.d.ts" },
      { srcName: "security.ts", dtsName: "security.d.ts" },
      { srcName: "crypto.ts", dtsName: "crypto.d.ts" },
      { srcName: "sanitizeCss.ts", dtsName: "sanitizeCss.d.ts" },
      { srcName: "contract.ts", dtsName: "contract.d.ts" },
      { srcName: "schema.ts", dtsName: "schema.d.ts" },
    ]);

    if (shouldFormat) {
      const fmtProc = Bun.spawnSync(
        ["bun", "fmt", "--no-script", "--", ...EXPORT_ARTIFACT_FILES],
        {
          cwd: targetDir,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      if (fmtProc.exitCode !== 0) {
        const stderr = new TextDecoder().decode(fmtProc.stderr).trim();
        throw new Error(
          `生成ファイルの bun fmt に失敗しました: ${stderr || `exitCode=${fmtProc.exitCode}`}`,
        );
      }
    }

    const outputs: Record<string, string> = {};
    for (const fileName of EXPORT_ARTIFACT_FILES) {
      outputs[fileName] = readFileSync(
        path.resolve(targetDir, fileName),
        "utf8",
      ).replace(/\r\n/g, "\n");
    }

    if (shouldWrite) {
      const distDir = path.resolve(root, "dist");
      rmSync(distDir, { recursive: true, force: true });
      cpSync(targetDir, distDir, { recursive: true });
    }

    return outputs;
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const checkOnly = Bun.argv.slice(2).includes("--check");
    if (checkOnly) {
      const rootDir = path.resolve(import.meta.dir, "..");
      const expectedFiles = await buildNodeCompatibleExports(rootDir, {
        write: false,
        format: true,
      });
      const verified = verifyDistExportsSync({
        rootDir,
        expectedFiles,
        forbidBunGlobal: true,
      });
      console.log(
        `✅ Node/Bun 互換 ESM エクスポート同期確認 OK (dist/): ${verified.files.length} ファイル`,
      );
    } else {
      const outputs = await buildNodeCompatibleExports();
      const names = Object.keys(outputs).join(", ");
      console.log(
        `✅ Node/Bun 互換 ESM エクスポートを生成しました (dist/): ${names}`,
      );
    }
  } catch (err) {
    console.error(
      `[build:exports][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
