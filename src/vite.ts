/**
 * Vite 向けアプリメタ情報・変更履歴・README 安全注入ヘルパー (`@ankred/toolkit-dev/vite`)
 *
 * `vite` 自体にも `Bun.` グローバル API にもランタイム依存せず、 Node.js / Bun いずれの `vite.config.ts`
 * でもそのまま利用できる純粋な定義オブジェクトを生成する。
 */

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  collectGitChangelog,
  normalizeRepositoryUrl as normalizeRepositoryUrlCore,
  toFlatChangelogEntries,
} from "./commitHistory.ts";
import { loadAndRenderAppReadme } from "./readme.ts";
import { escapeHtml } from "./readmeInline.ts";

/** リポジトリ URL 表記を標準 HTTPS URL へ正規化する */
export function normalizeRepositoryUrl(rawRepoUrl: string): string {
  return normalizeRepositoryUrlCore(rawRepoUrl);
}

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
  transform?: (code: string, id: string) => { code: string; map: null } | null;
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
      req: { url?: string },
      res: {
        statusCode: number;
        setHeader: (k: string, v: string) => void;
        end: (body: Uint8Array) => void;
      },
      next: () => void,
    ) => void,
  ) => void;
}

const README_ASSET_MIME_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
};

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function extractRawRepositoryUrl(rawRepo: unknown): string {
  if (typeof rawRepo === "string") return rawRepo;
  if (
    rawRepo &&
    typeof rawRepo === "object" &&
    "url" in rawRepo &&
    typeof (rawRepo as { url?: unknown }).url === "string"
  ) {
    return (rawRepo as { url: string }).url;
  }
  return "";
}

function extractAuthorInfo(rawAuthor: unknown): { name: string; url: string } {
  let name = "ANKRED";
  let url = "https://ank.red";
  if (typeof rawAuthor === "string" && rawAuthor.trim()) {
    name = rawAuthor.trim();
  } else if (rawAuthor && typeof rawAuthor === "object") {
    const a = rawAuthor as { name?: unknown; url?: unknown };
    name = asNonEmptyString(a.name) ?? name;
    url = asNonEmptyString(a.url) ?? url;
  }
  return { name, url };
}

/** `package.json` から ANKRED 標準のアプリメタ情報を安全に抽出・正規化する */
export function extractAppMeta(
  packageJson: Record<string, unknown>,
  overrides: Partial<AppMeta> = {},
): AppMeta {
  const pkgName = asNonEmptyString(packageJson["name"]) ?? "app";
  const normalizedRepoUrl = normalizeRepositoryUrl(
    extractRawRepositoryUrl(packageJson["repository"]),
  );
  const repoNameFromUrl = normalizedRepoUrl
    ? normalizedRepoUrl.replace(/^https?:\/\/[^/]+\/[^/]+\//, "")
    : pkgName;
  const author = extractAuthorInfo(packageJson["author"]);
  const fallbackLicense = packageJson["private"] === true ? "UNLICENSED" : "";

  const base: AppMeta = {
    APP_TITLE: asNonEmptyString(packageJson["appTitle"]) ?? pkgName,
    APP_VERSION: asNonEmptyString(packageJson["version"]) ?? "0.0.0",
    APP_HOMEPAGE:
      asNonEmptyString(packageJson["homepage"]) ?? normalizedRepoUrl,
    APP_DESCRIPTION: asNonEmptyString(packageJson["description"]) ?? "",
    APP_AUTHOR_NAME: author.name,
    APP_AUTHOR_URL: author.url,
    APP_REPOSITORY_URL: normalizedRepoUrl,
    APP_REPOSITORY_NAME: repoNameFromUrl || pkgName,
    APP_LICENSE: asNonEmptyString(packageJson["license"]) ?? fallbackLicense,
  };

  return {
    ...base,
    ...overrides,
  };
}

/** Vite の `define` オプションへそのまま展開できる `__APP_*__` 定数マップを生成する */
export function createAppDefines(
  options: CreateAppDefinesOptions,
): Record<string, string> {
  const meta = extractAppMeta(options.packageJson, options.overrides);
  const defines: Record<string, string> = {
    __APP_TITLE__: JSON.stringify(meta.APP_TITLE),
    __APP_VERSION__: JSON.stringify(meta.APP_VERSION),
    __APP_HOMEPAGE__: JSON.stringify(meta.APP_HOMEPAGE),
    __APP_DESCRIPTION__: JSON.stringify(meta.APP_DESCRIPTION),
    __APP_AUTHOR_NAME__: JSON.stringify(meta.APP_AUTHOR_NAME),
    __APP_AUTHOR_URL__: JSON.stringify(meta.APP_AUTHOR_URL),
    __APP_REPOSITORY_URL__: JSON.stringify(meta.APP_REPOSITORY_URL),
    __APP_REPOSITORY_NAME__: JSON.stringify(meta.APP_REPOSITORY_NAME),
    __APP_LICENSE__: JSON.stringify(meta.APP_LICENSE),
  };

  if (options.includeChangelog) {
    try {
      const releases = collectGitChangelog({
        cwd: options.cwd ?? process.cwd(),
        limit: options.changelogLimit ?? 120,
        includeUnreleased: options.includeUnreleased ?? true,
        includePrereleaseTags: options.includePrereleaseTags ?? true,
        strict: false,
      });
      const payload =
        options.changelogFormat === "flat"
          ? toFlatChangelogEntries(releases)
          : releases;
      defines["__APP_CHANGELOG__"] = JSON.stringify(payload);
    } catch {
      defines["__APP_CHANGELOG__"] = "[]";
    }
  }

  if (options.includeReadme) {
    try {
      let resolvedLinkBaseUrl = options.readmeLinkBaseUrl;
      if (
        resolvedLinkBaseUrl === undefined &&
        options.rewriteReadmeRelativeLinks &&
        meta.APP_REPOSITORY_URL
      ) {
        const branch =
          asNonEmptyString(options.readmeLinkBranch)?.replace(
            /^\/+|\/+$/g,
            "",
          ) ?? "prime";
        resolvedLinkBaseUrl = `${meta.APP_REPOSITORY_URL.replace(/\/+$/, "")}/blob/${branch}`;
      }
      const rendered = loadAndRenderAppReadme({
        cwd: options.cwd ?? process.cwd(),
        readmeFile: options.readmeFile,
        imageBaseUrl: options.readmeImageBaseUrl,
        linkBaseUrl: resolvedLinkBaseUrl,
      });
      defines["__APP_README_HTML__"] = JSON.stringify(rendered.html);
      defines["__APP_README_TOC__"] = JSON.stringify(rendered.toc);
    } catch {
      defines["__APP_README_HTML__"] = '""';
      defines["__APP_README_TOC__"] = "[]";
    }
  }

  return defines;
}

function normalizeUrlPrefix(raw: string | undefined): string {
  const trimmed = raw?.trim() || "/README/img/";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

/**
 * `README/img/` 配下の画像アセットを開発・プレビューサーバー配信およびビルド出力へ同梱する Vite プラグイン
 *
 * `decodeURIComponent` 失敗やパストラバーサル（`..`・ディレクトリ外参照）を安全に拒否する。
 */
export function readmeAssetsPlugin(
  options: string | ReadmeAssetsPluginOptions = {},
): ViteCompatiblePlugin {
  const normalized =
    typeof options === "string" ? { rootDir: options } : options;
  const projectRoot = path.resolve(normalized.rootDir ?? process.cwd());
  const imgDir = path.resolve(projectRoot, "README", "img");
  const imgDirWithSep = `${imgDir}${path.sep}`;
  const urlPrefix = normalizeUrlPrefix(normalized.urlPrefix);
  const bundlePrefix = urlPrefix.replace(/^\/+/, "");

  const registerMiddleware = (
    middlewares: ReadmeAssetMiddlewareStack,
  ): void => {
    middlewares.use((req, res, next) => {
      const reqUrl = (req.url ?? "").split("?")[0] ?? "";
      const idx = reqUrl.indexOf(urlPrefix);
      if (idx < 0) {
        next();
        return;
      }

      let relName: string;
      try {
        relName = decodeURIComponent(reqUrl.slice(idx + urlPrefix.length));
      } catch {
        next();
        return;
      }

      if (
        !relName ||
        relName.includes("..") ||
        relName.includes("/") ||
        relName.includes("\\") ||
        relName.includes("\0")
      ) {
        next();
        return;
      }

      const fullPath = path.resolve(imgDir, relName);
      if (!fullPath.startsWith(imgDirWithSep)) {
        next();
        return;
      }

      try {
        const lstat = lstatSync(fullPath);
        if (lstat.isSymbolicLink() || !lstat.isFile()) {
          next();
          return;
        }
        const mime =
          README_ASSET_MIME_TYPES[path.extname(relName).toLowerCase()] ??
          "application/octet-stream";
        res.statusCode = 200;
        res.setHeader("Content-Type", mime);
        res.end(readFileSync(fullPath));
      } catch {
        next();
      }
    });
  };

  return {
    name: "ankred-readme-assets",
    configureServer(server) {
      registerMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      registerMiddleware(server.middlewares);
    },
    generateBundle() {
      let entries: string[] = [];
      try {
        entries = readdirSync(imgDir);
      } catch {
        return;
      }
      for (const name of entries) {
        const fullPath = path.join(imgDir, name);
        try {
          const lstat = lstatSync(fullPath);
          if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
          this.emitFile({
            type: "asset",
            fileName: `${bundlePrefix}${name}`,
            source: readFileSync(fullPath),
          });
        } catch {
          // 読み込み不可ファイルはスキップ
        }
      }
    },
  };
}

/** HTML テキスト・属性値向けに特殊文字（`&`, `<`, `>`, `"`, `'`）をエスケープする */
export function escapeHtmlText(value: string): string {
  return escapeHtml(value);
}

/** `index.html` 内の `{APP_*}` プレースホルダを HTML エスケープ済みメタ情報で安全に置換する Vite プラグイン */
export function appHtmlPlaceholdersPlugin(
  options: AppHtmlPlaceholdersOptions,
): ViteCompatiblePlugin {
  const meta =
    options.meta ??
    (options.packageJson ? extractAppMeta(options.packageJson) : undefined);

  const table: Record<string, string> = {};
  if (meta) {
    table["APP_TITLE"] = meta.APP_TITLE;
    table["APP_VERSION"] = meta.APP_VERSION;
    table["APP_HOMEPAGE"] = meta.APP_HOMEPAGE;
    table["APP_DESCRIPTION"] = meta.APP_DESCRIPTION;
    table["APP_AUTHOR"] = meta.APP_AUTHOR_NAME;
    table["APP_AUTHOR_NAME"] = meta.APP_AUTHOR_NAME;
    table["APP_AUTHOR_URL"] = meta.APP_AUTHOR_URL;
    table["APP_URL"] = meta.APP_HOMEPAGE;
    table["APP_REPOSITORY_URL"] = meta.APP_REPOSITORY_URL;
    table["APP_REPOSITORY_NAME"] = meta.APP_REPOSITORY_NAME;
    table["APP_LICENSE"] = meta.APP_LICENSE;
  }
  if (options.replacements) {
    for (const [key, value] of Object.entries(options.replacements)) {
      table[key] = value;
    }
  }

  return {
    name: "ankred-app-html-placeholders",
    transformIndexHtml(html: string): string {
      return html.replace(/\{([A-Z0-9_]+)\}/g, (match, key: string) => {
        if (!Object.prototype.hasOwnProperty.call(table, key)) {
          return match;
        }
        return escapeHtmlText(table[key] ?? "");
      });
    },
  };
}

/** メジャー・マイナー・パッチ番号を Lightning CSS `targets` 形式の 24bit 整数へ変換する */
export function encodeLightningCssVersion(
  major: number,
  minor = 0,
  patch = 0,
): number {
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}

/**
 * ANKRED 標準の Lightning CSS ブラウザターゲット（WebView2 / Linux WebKitGTK / Safari PWA /
 * 最新ブラウザ）
 */
export const ANKRED_LIGHTNINGCSS_TARGETS: Readonly<LightningCssBrowserTargets> =
  Object.freeze({
    chrome: encodeLightningCssVersion(105, 0),
    edge: encodeLightningCssVersion(105, 0),
    firefox: encodeLightningCssVersion(115, 0),
    safari: encodeLightningCssVersion(15, 4),
    ios_saf: encodeLightningCssVersion(15, 4),
  });

/** Vite 8 標準組み込みの Lightning CSS による自動ベンダープレフィックス付与・構文降格設定を生成する */
export function createStandardCssConfig(
  options: StandardCssConfigOptions = {},
): StandardCssConfig {
  const targets: LightningCssBrowserTargets = {
    ...ANKRED_LIGHTNINGCSS_TARGETS,
    ...options.targets,
  };
  return {
    transformer: "lightningcss",
    lightningcss: {
      targets,
      ...(options.errorRecovery !== undefined
        ? { errorRecovery: options.errorRecovery }
        : {}),
    },
  };
}

const UNUSED_BEERCSS_FONT_FACE_RE =
  /@font-face\s*\{[^{}]*font-family\s*:\s*["']?Material Symbols (?:Rounded|Sharp|Subset)["']?\s*;[^{}]*\}/gi;

const BEERCSS_JSDELIVR_FALLBACK_RE =
  /,\s*url\(\s*["']?https:\/\/cdn\.jsdelivr\.net\/[^)"']+["']?\s*\)(?:\s*format\(\s*["'][^"']*["']\s*\))?/gi;

const BEERCSS_CSS_PATH_RE =
  /\/node_modules\/beercss\/dist\/cdn\/beer(?:\.min)?\.css$/i;

/**
 * BeerCSS CSS 文字列から未使用の `@font-face` と CDN フォールバック URL を取り除く
 *
 * `Material Symbols Outlined` のローカル `url(material-symbols-outlined.woff2)`
 * は保持する。
 */
export function sanitizeBeerCssFonts(css: string): string {
  return css
    .replace(UNUSED_BEERCSS_FONT_FACE_RE, "")
    .replace(BEERCSS_JSDELIVR_FALLBACK_RE, "");
}

function transformBeerCssModule(
  code: string,
  id: string,
): { code: string; map: null } | null {
  const normalized = id.replaceAll("\\", "/").split("?")[0] ?? "";
  if (!BEERCSS_CSS_PATH_RE.test(normalized)) {
    return null;
  }
  const sanitized = sanitizeBeerCssFonts(code);
  if (sanitized === code) {
    return null;
  }
  return { code: sanitized, map: null };
}

/** `beercss/dist/cdn/beer(.min).css` に対して事前フォント整理を適用する Vite プラグイン */
export function beerCssFontSanitizerPlugin(): ViteCompatiblePlugin {
  return {
    name: "ankred-beercss-font-sanitizer",
    enforce: "pre",
    transform: transformBeerCssModule,
  };
}

/** Vite 設定へ Lightning CSS 自動プレフィックス変換・CSS 圧縮・BeerCSS 外部フォント除去を既定注入するプラグイン */
export function ankredCssPlugin(
  options: StandardCssConfigOptions = {},
): ViteCompatiblePlugin {
  const standardCss = createStandardCssConfig(options);
  const enableBeerCssSanitizer = options.sanitizeBeerCss !== false;
  return {
    name: "ankred-lightningcss",
    enforce: "pre",
    config(userConfig: Record<string, unknown>): Record<string, unknown> {
      const existingCss =
        userConfig["css"] && typeof userConfig["css"] === "object"
          ? (userConfig["css"] as Record<string, unknown>)
          : {};
      const existingBuild =
        userConfig["build"] && typeof userConfig["build"] === "object"
          ? (userConfig["build"] as Record<string, unknown>)
          : {};
      const cssPatch: Record<string, unknown> = {};
      if (existingCss["transformer"] === undefined) {
        cssPatch["transformer"] = standardCss.transformer;
      }
      if (existingCss["lightningcss"] === undefined) {
        cssPatch["lightningcss"] = standardCss.lightningcss;
      }
      const buildPatch: Record<string, unknown> = {};
      if (existingBuild["cssMinify"] === undefined) {
        buildPatch["cssMinify"] = "lightningcss";
      }
      return {
        css: cssPatch,
        build: buildPatch,
      };
    },
    ...(enableBeerCssSanitizer ? { transform: transformBeerCssModule } : {}),
  };
}
