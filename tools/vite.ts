/**
 * Vite 向けアプリメタ情報・変更履歴注入ヘルパー (`@ankred/toolkit-dev/vite`)
 *
 * `vite` 自体にはランタイム依存せず、`vite.config.ts` の `define` や HTML 置換で
 * そのまま利用できる純粋なオブジェクトを生成する。
 */

import { collectGitChangelog, toFlatChangelogEntries } from "./changelog.ts";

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
  /** Git 履歴の参照ディレクトリ（既定: `process.cwd()`） */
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
  /** 任意のメタ情報上書き */
  overrides?: Partial<AppMeta>;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

/**
 * `package.json` から ANKRED 標準のアプリメタ情報を安全に抽出・正規化する
 */
export function extractAppMeta(
  packageJson: Record<string, unknown>,
  overrides: Partial<AppMeta> = {},
): AppMeta {
  const pkgName = asNonEmptyString(packageJson.name) ?? "app";
  const rawRepo = packageJson.repository;
  let rawRepoUrl = "";
  if (typeof rawRepo === "string") {
    rawRepoUrl = rawRepo;
  } else if (
    rawRepo &&
    typeof rawRepo === "object" &&
    "url" in rawRepo &&
    typeof (rawRepo as { url?: unknown }).url === "string"
  ) {
    rawRepoUrl = (rawRepo as { url: string }).url;
  }

  const normalizedRepoUrl = rawRepoUrl
    .trim()
    .replace(/^git\+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");

  const repoNameFromUrl = normalizedRepoUrl
    ? normalizedRepoUrl.replace(/^https?:\/\/[^/]+\/[^/]+\//, "")
    : pkgName;

  const rawAuthor = packageJson.author;
  let authorName = "ANKRED";
  let authorUrl = "https://ank.red";
  if (typeof rawAuthor === "string" && rawAuthor.trim()) {
    authorName = rawAuthor.trim();
  } else if (rawAuthor && typeof rawAuthor === "object") {
    const a = rawAuthor as { name?: unknown; url?: unknown };
    authorName = asNonEmptyString(a.name) ?? authorName;
    authorUrl = asNonEmptyString(a.url) ?? authorUrl;
  }

  const base: AppMeta = {
    APP_TITLE: asNonEmptyString(packageJson.appTitle) ?? pkgName,
    APP_VERSION: asNonEmptyString(packageJson.version) ?? "0.0.0",
    APP_HOMEPAGE: asNonEmptyString(packageJson.homepage) ?? normalizedRepoUrl,
    APP_DESCRIPTION: asNonEmptyString(packageJson.description) ?? "",
    APP_AUTHOR_NAME: authorName,
    APP_AUTHOR_URL: authorUrl,
    APP_REPOSITORY_URL: normalizedRepoUrl,
    APP_REPOSITORY_NAME: repoNameFromUrl || pkgName,
    APP_LICENSE: asNonEmptyString(packageJson.license) ?? "GPL-3.0-only",
  };

  return {
    ...base,
    ...overrides,
  };
}

/**
 * Vite の `define` オプションへそのまま展開できる `__APP_*__` 定数マップを生成する
 */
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
      });
      const payload =
        options.changelogFormat === "flat"
          ? toFlatChangelogEntries(releases)
          : releases;
      defines.__APP_CHANGELOG__ = JSON.stringify(payload);
    } catch {
      defines.__APP_CHANGELOG__ = "[]";
    }
  }

  return defines;
}
