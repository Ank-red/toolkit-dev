import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** リリース自動化 (`ank-release`) 向け設定 */
export interface ReleaseConfig {
  /** 標準の事前検証の前に実行する追加コマンド一覧 */
  preflightBefore?: string[][];
  /** 標準の事前検証を完全に置き換えるコマンド一覧 */
  preflight?: string[][];
  /** 標準の事前検証の後に実行する追加コマンド一覧 */
  preflightAfter?: string[][];
  /** Cargo.lock 同期時のクレート名（未指定時は Cargo.toml から自動検出） */
  crateName?: string;
  /** プレリリース識別子の既定値（既定: "pre"） */
  defaultPreTag?: string;
  /** バージョン更新コミット時に自動生成・ステージングする CHANGELOG パス（`true` で `README/CHANGELOG.md`） */
  changelogFile?: string | boolean;
}

/** AI コンテキスト出力 (`ank-context`) 向け設定 */
export interface ContextConfig {
  /** 出力先 Markdown ファイル名（未指定時は context_<ディレクトリ名>.md） */
  outputFile?: string;
  /** 1 ファイルあたりの最大サイズ上限 KB（既定: 256） */
  maxFileSizeKb?: number;
  /** 出力 Markdown 全体の最大サイズ上限 KB（既定: 1024、0 で無制限） */
  maxTotalSizeKb?: number;
  /** 追加の除外パスパターン（前方一致または完全一致） */
  extraIgnore?: string[];
  /** パス深さに関係なく除外するファイル名 */
  ignoreBasenames?: string[];
  /** 追加・上書きする拡張子とシンタックスハイライト言語の対応表 */
  extLangMap?: Record<string, string>;
}

/** リリースノート生成 (`ank-release-notes`) 向け設定 */
export interface ReleaseNotesConfig {
  /** リリースノート冒頭に挿入する説明文 */
  intro?: string;
  /** リリースノート末尾に挿入する補足文（配布パッケージ案内等） */
  footer?: string;
}

/** バージョン履歴生成 (`ank-changelog`) 向け設定 */
export interface ChangelogConfig {
  /** 出力先 Markdown パス（既定: `README/CHANGELOG.md`） */
  outputFile?: string;
  /** 走査する最大コミット数（既定: 300） */
  limit?: number;
  /** プレリリースタグをリリース見出しに含めるか（既定: `true`） */
  includePrereleaseTags?: boolean;
  /** 未リリースコミットを含めるか（既定: `true`） */
  includeUnreleased?: boolean;
}

/** リポジトリ規約・構造検証 (`ank-verify`) 向け設定 */
export interface VerifyConfig {
  /** スキップする検証ルール ID の一覧 */
  skipRules?: string[];
  /** 1 ファイルあたりの最大許容行数（既定: 800） */
  maxFileLines?: number;
  /** 検証対象から除外する相対パス接頭辞の一覧 */
  ignorePaths?: string[];
}

/** `@ankred/toolkit-dev` のプロジェクト設定 */
export interface ToolkitDevConfig {
  release?: ReleaseConfig;
  context?: ContextConfig;
  releaseNotes?: ReleaseNotesConfig;
  changelog?: ChangelogConfig;
  verify?: VerifyConfig;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeConfigSection<T>(
  base: T | undefined,
  override: unknown,
): T | undefined {
  const hasBase = isPlainObject(base);
  const hasOverride = isPlainObject(override);
  if (!hasBase && !hasOverride) return undefined;
  return {
    ...(hasBase ? (base as Record<string, unknown>) : {}),
    ...(hasOverride ? override : {}),
  } as T;
}

/**
 * 指定ディレクトリから `toolkit-dev.config.json` または `package.json#toolkitDev` を読み込む
 * （両方存在する場合は `toolkit-dev.config.json` を優先してマージする）
 */
export function loadToolkitDevConfig(cwd: string): ToolkitDevConfig {
  let merged: ToolkitDevConfig = {};

  const pkgPath = path.resolve(cwd, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (isPlainObject(pkg) && isPlainObject(pkg.toolkitDev)) {
        const td = pkg.toolkitDev;
        merged = {
          release: mergeConfigSection<ReleaseConfig>(undefined, td.release),
          context: mergeConfigSection<ContextConfig>(undefined, td.context),
          releaseNotes: mergeConfigSection<ReleaseNotesConfig>(
            undefined,
            td.releaseNotes,
          ),
          changelog: mergeConfigSection<ChangelogConfig>(
            undefined,
            td.changelog,
          ),
          verify: mergeConfigSection<VerifyConfig>(undefined, td.verify),
        };
      }
    } catch {
      // package.json の読み込み失敗時は無視して既定値で継続
    }
  }

  const configJsonPath = path.resolve(cwd, "toolkit-dev.config.json");
  if (existsSync(configJsonPath)) {
    const fileConfig: unknown = JSON.parse(
      readFileSync(configJsonPath, "utf8"),
    );
    if (isPlainObject(fileConfig)) {
      merged = {
        release: mergeConfigSection<ReleaseConfig>(
          merged.release,
          fileConfig.release,
        ),
        context: mergeConfigSection<ContextConfig>(
          merged.context,
          fileConfig.context,
        ),
        releaseNotes: mergeConfigSection<ReleaseNotesConfig>(
          merged.releaseNotes,
          fileConfig.releaseNotes,
        ),
        changelog: mergeConfigSection<ChangelogConfig>(
          merged.changelog,
          fileConfig.changelog,
        ),
        verify: mergeConfigSection<VerifyConfig>(
          merged.verify,
          fileConfig.verify,
        ),
      };
    }
  }

  return merged;
}
