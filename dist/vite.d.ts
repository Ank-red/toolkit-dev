/**
 * Vite 向けアプリメタ情報・変更履歴・README 安全注入ヘルパー (`@ankred/toolkit-dev/vite`)
 *
 * `vite` 自体にも `Bun.` グローバル API にもランタイム依存せず、 Node.js / Bun いずれの `vite.config.ts`
 * でもそのまま利用できる純粋な定義オブジェクトを生成する。
 */
/** リポジトリ URL 表記を標準 HTTPS URL へ正規化する */
export declare function normalizeRepositoryUrl(rawRepoUrl: string): string;
/** 正規化済みアプリメタ情報 */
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
/** `createAppDefines` の入力オプション */
export interface CreateAppDefinesOptions {
  packageJson: Record<string, unknown>;
  /** Git 履歴および README の参照ディレクトリ（既定: `process.cwd()`） */
  cwd?: string;
  /** `__APP_CHANGELOG__` を自動注入するか（既定: `false`） */
  includeChangelog?: boolean;
  /** `__APP_CHANGELOG__` の出力形式（`"releases"`: タグ単位配列 / `"flat"`: フラット配列） */
  changelogFormat?: "releases" | "flat";
  /** 変更履歴として読み込む最大コミット数（既定: 120） */
  changelogLimit?: number;
  /** 未リリースコミットを含めるか（既定: `true`） */
  includeUnreleased?: boolean;
  /** プレリリースタグをリリース区切りに含めるか（既定: `true`） */
  includePrereleaseTags?: boolean;
  /** `__APP_README_HTML__` と `__APP_README_TOC__` を自動注入するか（既定: `false`） */
  includeReadme?: boolean;
  /** 読み込む README の相対ファイルパス（既定: `"README.md"`） */
  readmeFile?: string;
  /** README 内相対画像のベース URL（`https://` / `http://` または `/` 始まり） */
  readmeImageBaseUrl?: string;
  /** README 内相対ドキュメントリンクのベース URL（`https://` / `http://` または `/` 始まり） */
  readmeLinkBaseUrl?: string;
  /**
   * `readmeLinkBaseUrl` 未指定時にリポジトリ URL の `/blob/<branch>` へ相対リンクを書き換えるか（既定:
   * `false`）
   */
  rewriteReadmeRelativeLinks?: boolean;
  /** `rewriteReadmeRelativeLinks` 有効時に用いるブランチ名（既定: `"prime"`） */
  readmeLinkBranch?: string;
  /** 任意のメタ情報上書き */
  overrides?: Partial<AppMeta>;
}
/** `readmeAssetsPlugin` の設定オプション */
export interface ReadmeAssetsPluginOptions {
  /** プロジェクトルートディレクトリ（既定: `process.cwd()`） */
  rootDir?: string;
  /** 画像配信 URL 接頭辞（既定: `"/README/img/"`） */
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
/** `createStandardCssConfig` / `ankredCssPlugin` の設定オプション */
export interface StandardCssConfigOptions {
  /** 個別に上書きするブラウザターゲット（未指定時は `ANKRED_LIGHTNINGCSS_TARGETS`） */
  targets?: LightningCssBrowserTargets;
  /** 非標準ベンダー構文混在時にエラー回復を有効にするか */
  errorRecovery?: boolean;
  /** BeerCSS CSS から未使用フォントと外部 CDN フォールバックを自動除去するか（既定: `true`） */
  sanitizeBeerCss?: boolean;
}
/** Vite `css` 設定へそのまま渡せる Lightning CSS 標準設定 */
export interface StandardCssConfig {
  transformer: "lightningcss";
  lightningcss: {
    targets: LightningCssBrowserTargets;
    errorRecovery?: boolean;
  };
}
/** Vite プラグインとの構造的互換型（`vite` へのランタイム依存を回避） */
export interface ViteCompatiblePlugin {
  name: string;
  enforce?: "pre" | "post";
  config?: (userConfig: Record<string, unknown>) => Record<string, unknown>;
  transform?: (
    code: string,
    id: string,
  ) => {
    code: string;
    map: null;
  } | null;
  configureServer?: (server: {
    middlewares: ReadmeAssetMiddlewareStack;
  }) => void;
  configurePreviewServer?: (server: {
    middlewares: ReadmeAssetMiddlewareStack;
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
/** `appHtmlPlaceholdersPlugin` の入力オプション */
export interface AppHtmlPlaceholdersOptions {
  /** メタ情報の抽出元 `package.json`（`meta` 未指定時に使用） */
  packageJson?: Record<string, unknown>;
  /** 抽出済みまたは手動構成のアプリメタ情報 */
  meta?: AppMeta;
  /** 追加・上書きするプレースホルダ置換マップ（キーは `{KEY}` の `KEY` 部分、値は自動 HTML エスケープ） */
  replacements?: Readonly<Record<string, string>>;
}
interface ReadmeAssetMiddlewareStack {
  use: (
    handler: (
      req: {
        url?: string;
      },
      res: {
        statusCode: number;
        setHeader: (k: string, v: string) => void;
        end: (body: Uint8Array) => void;
      },
      next: () => void,
    ) => void,
  ) => void;
}
/** `package.json` から ANKRED 標準のアプリメタ情報を安全に抽出・正規化する */
export declare function extractAppMeta(
  packageJson: Record<string, unknown>,
  overrides?: Partial<AppMeta>,
): AppMeta;
/** Vite の `define` オプションへそのまま展開できる `__APP_*__` 定数マップを生成する */
export declare function createAppDefines(
  options: CreateAppDefinesOptions,
): Record<string, string>;
/**
 * `README/img/` 配下の画像アセットを開発・プレビューサーバー配信およびビルド出力へ同梱する Vite プラグイン
 *
 * `decodeURIComponent` 失敗やパストラバーサル（`..`・ディレクトリ外参照）を安全に拒否する。
 */
export declare function readmeAssetsPlugin(
  options?: string | ReadmeAssetsPluginOptions,
): ViteCompatiblePlugin;
/** HTML テキスト・属性値向けに特殊文字（`&`, `<`, `>`, `"`, `'`）をエスケープする */
export declare function escapeHtmlText(value: string): string;
/** `index.html` 内の `{APP_*}` プレースホルダを HTML エスケープ済みメタ情報で安全に置換する Vite プラグイン */
export declare function appHtmlPlaceholdersPlugin(
  options: AppHtmlPlaceholdersOptions,
): ViteCompatiblePlugin;
/** メジャー・マイナー・パッチ番号を Lightning CSS `targets` 形式の 24bit 整数へ変換する */
export declare function encodeLightningCssVersion(
  major: number,
  minor?: number,
  patch?: number,
): number;
/**
 * ANKRED 標準の Lightning CSS ブラウザターゲット（WebView2 / Linux WebKitGTK / Safari PWA /
 * 最新ブラウザ）
 */
export declare const ANKRED_LIGHTNINGCSS_TARGETS: Readonly<LightningCssBrowserTargets>;
/** Vite 8 標準組み込みの Lightning CSS による自動ベンダープレフィックス付与・構文降格設定を生成する */
export declare function createStandardCssConfig(
  options?: StandardCssConfigOptions,
): StandardCssConfig;
/**
 * BeerCSS CSS 文字列から未使用の `@font-face` と CDN フォールバック URL を取り除く
 *
 * `Material Symbols Outlined` のローカル `url(material-symbols-outlined.woff2)`
 * は保持する。
 */
export declare function sanitizeBeerCssFonts(css: string): string;
/** `beercss/dist/cdn/beer(.min).css` に対して事前フォント整理を適用する Vite プラグイン */
export declare function beerCssFontSanitizerPlugin(): ViteCompatiblePlugin;
/** Vite 設定へ Lightning CSS 自動プレフィックス変換・CSS 圧縮・BeerCSS 外部フォント除去を既定注入するプラグイン */
export declare function ankredCssPlugin(
  options?: StandardCssConfigOptions,
): ViteCompatiblePlugin;
export {};
