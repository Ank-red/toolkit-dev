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
  /** `readmeLinkBaseUrl` 未指定時にリポジトリ URL の `/blob/<branch>` へ相対リンクを書き換えるか（既定: `false`） */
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

/** Vite プラグインとの構造的互換型（`vite` へのランタイム依存を回避） */
export interface ViteCompatiblePlugin {
  name: string;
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

/** `appHtmlPlaceholdersPlugin` の入力オプション */
export interface AppHtmlPlaceholdersOptions {
  /** メタ情報の抽出元 `package.json`（`meta` 未指定時に使用） */
  packageJson?: Record<string, unknown>;
  /** 抽出済みまたは手動構成のアプリメタ情報 */
  meta?: AppMeta;
  /** 追加・上書きするプレースホルダ置換マップ（値は自動 HTML エスケープ） */
  replacements?: Readonly<Record<string, string>>;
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

/** `README/img/` 配下の画像アセットを開発・プレビューサーバー配信およびビルド出力へ同梱する Vite プラグイン */
export declare function readmeAssetsPlugin(
  options?: string | ReadmeAssetsPluginOptions,
): ViteCompatiblePlugin;

/** HTML テキスト・属性値向けに特殊文字をエスケープする */
export declare function escapeHtmlText(value: string): string;

/** `index.html` 内の `{APP_*}` プレースホルダを HTML エスケープ済みメタ情報で安全に置換する Vite プラグイン */
export declare function appHtmlPlaceholdersPlugin(
  options: AppHtmlPlaceholdersOptions,
): ViteCompatiblePlugin;
