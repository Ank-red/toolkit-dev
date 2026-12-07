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
  /** 任意のメタ情報上書き */
  overrides?: Partial<AppMeta>;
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
