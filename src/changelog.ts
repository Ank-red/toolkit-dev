#!/usr/bin/env bun
/**
 * ANKRED 共通バージョン履歴・CHANGELOG 生成ツール (`ank-changelog`)
 *
 * 単一の Git コミット履歴パーサーから以下を生成する（外部バイナリ依存ゼロ）：
 *   - リポジトリ内 `README/CHANGELOG.md`
 *   - アプリ内変更履歴 (`__APP_CHANGELOG__`) 用構造化データ
 *   - リリースノート (`ank-release-notes`) と共通の 5 種コミット分類
 *
 * 使い方:
 *   ank-changelog [--out <file>] [--repo-url <url>] [--limit <n>] [--no-pre] [--no-unreleased] [--json] [--cwd <dir>]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseCliArgs, parseNonNegativeIntegerOption } from "./cliArgs.ts";
import type {
  ChangelogCategory,
  ChangelogCommitEntry,
  ChangelogRelease,
  ClassifiedCommit,
  CollectGitChangelogOptions,
  FlatCommitEntry,
} from "./commitHistory.ts";
import {
  CATEGORY_RULES,
  classifyCommitSubject,
  collectGitChangelog,
  extractSemverTag,
  HIDDEN_PREFIXES,
  IGNORED_STANDALONE_SUBJECT,
  toFlatChangelogEntries,
} from "./commitHistory.ts";
import { loadToolkitDevConfig } from "./config.ts";
import { resolveSafeRepoPath } from "./semver.ts";

export {
  CATEGORY_RULES,
  classifyCommitSubject,
  collectGitChangelog,
  extractSemverTag,
  HIDDEN_PREFIXES,
  IGNORED_STANDALONE_SUBJECT,
  toFlatChangelogEntries,
};
export type {
  ChangelogCategory,
  ChangelogCommitEntry,
  ChangelogRelease,
  ClassifiedCommit,
  CollectGitChangelogOptions,
  FlatCommitEntry,
};

/** Markdown フォーマットオプション */
export interface FormatChangelogOptions {
  title?: string;
  repoUrl?: string;
}

/** CHANGELOG ファイル生成オプション */
export interface GenerateChangelogFileOptions {
  cwd: string;
  outputFile?: string;
  repoUrl?: string;
  limit?: number;
  includeUnreleased?: boolean;
  includePrereleaseTags?: boolean;
  /** 未タグ HEAD 側コミット群に付与する予定リリースバージョン（例: `v1.0.0` または `1.0.0`） */
  pendingReleaseTag?: string;
  /** `pendingReleaseTag` 指定時に見出しへ記載する日付（YYYY-MM-DD、既定: 当日） */
  pendingReleaseDate?: string;
}

/** CHANGELOG ファイル生成結果 */
export interface GenerateChangelogFileResult {
  outputPath: string;
  releaseCount: number;
}

/** カテゴリ別の Markdown 見出し */
export const CATEGORY_TITLES: readonly [ChangelogCategory, string][] = [
  ["add", "### ✨ 追加"],
  ["change", "### 🛠️ 変更・改善"],
  ["fix", "### 🐛 修正"],
  ["remove", "### 🗑️ 削除"],
  ["other", "### 📝 その他"],
];

/**
 * リリース履歴配列を `README/CHANGELOG.md` 形式の Markdown へ整形する
 */
export function formatChangelogMarkdown(
  releases: readonly ChangelogRelease[],
  options: FormatChangelogOptions = {},
): string {
  const title = options.title ?? "# 更新履歴";
  const repoUrl = options.repoUrl?.replace(/\/+$/, "");
  const out: string[] = [title, ""];

  if (releases.length === 0) {
    out.push("まだ記録された変更履歴はありません。", "");
    return out.join("\n");
  }

  for (const rel of releases) {
    const isTag = rel.version.startsWith("v");
    const displayVer = isTag ? rel.version.slice(1) : "Unreleased";
    const heading = isTag
      ? `## [${displayVer}] - ${rel.date}`
      : `## [${displayVer}]`;
    out.push(heading, "");

    const groups: Record<ChangelogCategory, ChangelogCommitEntry[]> = {
      add: [],
      change: [],
      fix: [],
      remove: [],
      other: [],
    };
    for (const commit of rel.commits) {
      groups[commit.category].push(commit);
    }

    for (const [key, catTitle] of CATEGORY_TITLES) {
      const items = groups[key];
      if (items.length === 0) continue;
      out.push(catTitle, "");
      for (const item of items) {
        const hashRef = repoUrl
          ? `[\`${item.hash}\`](${repoUrl}/commit/${item.hash})`
          : `\`${item.hash}\``;
        out.push(`- ${item.summary} (${hashRef})`);
      }
      out.push("");
    }
  }

  return `${out.join("\n").trimEnd()}\n`;
}

function normalizeRepoUrl(raw: string): string | undefined {
  const normalized = raw
    .trim()
    .replace(/^git\+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  return normalized || undefined;
}

function detectRepoUrlFromPackageJson(cwd: string): string | undefined {
  const pkgPath = path.resolve(cwd, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return undefined;
    }
    const pkg = parsed as { repository?: unknown };
    let raw = "";
    if (typeof pkg.repository === "string") {
      raw = pkg.repository;
    } else if (
      typeof pkg.repository === "object" &&
      pkg.repository !== null &&
      !Array.isArray(pkg.repository) &&
      typeof (pkg.repository as { url?: unknown }).url === "string"
    ) {
      raw = (pkg.repository as { url: string }).url;
    }
    return normalizeRepoUrl(raw);
  } catch {
    return undefined;
  }
}

/**
 * `Cargo.toml` テキストの `[package]` セクション内 `repository` から正規化済みリポジトリ URL を抽出する
 */
export function parseRepoUrlFromCargoToml(
  cargoTomlContent: string,
): string | undefined {
  const lines = cargoTomlContent.split(/\r?\n/);
  let inPackageSection = false;
  const pattern = /^repository\s*=\s*(["'])([^"']+)\1/;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[")) {
      inPackageSection = trimmed === "[package]";
      continue;
    }
    if (inPackageSection) {
      const match = pattern.exec(trimmed);
      if (match?.[2]) {
        return normalizeRepoUrl(match[2]);
      }
    }
  }
  return undefined;
}

/**
 * 指定ディレクトリの `Cargo.toml`（Pure Rust クレート等）からリポジトリ URL を検出する
 */
export function detectRepoUrlFromCargoToml(cwd: string): string | undefined {
  const cargoPath = path.resolve(cwd, "Cargo.toml");
  if (!existsSync(cargoPath)) return undefined;
  try {
    return parseRepoUrlFromCargoToml(readFileSync(cargoPath, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Git 履歴から `README/CHANGELOG.md` ファイルを生成・書き出す
 */
export function generateChangelogFile(
  options: GenerateChangelogFileOptions,
): GenerateChangelogFileResult {
  const cwd = path.resolve(options.cwd);
  const config = loadToolkitDevConfig(cwd).changelog;

  const outputFile =
    options.outputFile ?? config?.outputFile ?? "README/CHANGELOG.md";
  const outputPath = resolveSafeRepoPath(cwd, outputFile, "--out");
  const limit = options.limit ?? config?.limit ?? 0;
  const includePrereleaseTags =
    options.includePrereleaseTags ?? config?.includePrereleaseTags ?? true;
  const includeUnreleased =
    options.includeUnreleased ?? config?.includeUnreleased ?? true;
  const repoUrl =
    options.repoUrl ??
    detectRepoUrlFromPackageJson(cwd) ??
    detectRepoUrlFromCargoToml(cwd);

  const releases = collectGitChangelog({
    cwd,
    limit,
    includeUnreleased,
    includePrereleaseTags,
    pendingReleaseTag: options.pendingReleaseTag,
    pendingReleaseDate: options.pendingReleaseDate,
  });
  const markdown = formatChangelogMarkdown(releases, { repoUrl });

  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, markdown, "utf8");

  return {
    outputPath,
    releaseCount: releases.length,
  };
}

/**
 * CLI 引数をパースして CHANGELOG 生成または JSON 出力を実行する
 */
export function runChangelogCli(argv: string[]): void {
  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--no-pre", "--no-unreleased", "--json", "--help", "-h"],
    valueFlags: ["--out", "--repo-url", "--limit", "--cwd"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方: ank-changelog [オプション]",
        "",
        "オプション:",
        "  --out <FILE>       出力先 Markdown パス（既定: README/CHANGELOG.md）",
        "  --repo-url <URL>   コミットリンク用リポジトリ URL（省略時は package.json / Cargo.toml から自動検出）",
        "  --limit <N>        掲載する最大ユーザー向けコミット数（既定: 0 で無制限）",
        "  --no-pre           プレリリースタグをバージョン見出しから除外",
        "  --no-unreleased    未リリースのコミットを除外",
        "  --json             ファイル出力せず構造化 JSON を標準出力へ出力",
        "  --cwd <DIR>        対象リポジトリディレクトリ（既定: カレントディレクトリ）",
      ].join("\n"),
    );
    return;
  }

  if (parsed.positionals.length > 0) {
    throw new Error(`予期しない位置引数です: ${parsed.positionals.join(" ")}`);
  }

  const cwd = parsed.values.get("--cwd") ?? process.cwd();
  const outputFile = parsed.values.get("--out");
  const repoUrl = parsed.values.get("--repo-url");
  const limit = parseNonNegativeIntegerOption(
    parsed.values.get("--limit"),
    "--limit",
  );
  const includePrereleaseTags = parsed.flags.has("--no-pre")
    ? false
    : undefined;
  const includeUnreleased = parsed.flags.has("--no-unreleased")
    ? false
    : undefined;

  if (parsed.flags.has("--json")) {
    const config = loadToolkitDevConfig(path.resolve(cwd)).changelog;
    const releases = collectGitChangelog({
      cwd,
      limit: limit ?? config?.limit,
      includeUnreleased: includeUnreleased ?? config?.includeUnreleased,
      includePrereleaseTags:
        includePrereleaseTags ?? config?.includePrereleaseTags,
    });
    console.log(JSON.stringify(releases, null, 2));
    return;
  }

  const result = generateChangelogFile({
    cwd,
    outputFile,
    repoUrl,
    limit,
    includeUnreleased,
    includePrereleaseTags,
  });

  const relOut = path.relative(path.resolve(cwd), result.outputPath);
  console.log(
    `✅ ${result.releaseCount} 件のバージョン履歴を ${relOut} へ出力しました`,
  );
}

if (import.meta.main) {
  try {
    runChangelogCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[changelog][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
