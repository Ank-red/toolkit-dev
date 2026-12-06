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
import { parseCliArgs, parseNonNegativeNumberOption } from "./cliArgs.ts";
import { loadToolkitDevConfig } from "./config.ts";
import { compareSemver } from "./semver.ts";

/** コミット変更履歴の分類カテゴリ */
export type ChangelogCategory = "add" | "change" | "fix" | "remove" | "other";

/** 分類済みコミット情報 */
export interface ClassifiedCommit {
  category: ChangelogCategory;
  /** プレフィックスを除去した本文 */
  summary: string;
  /** 元の 1 行目サブジェクト */
  rawSubject: string;
}

/** 1 コミット分の変更履歴レコード */
export interface ChangelogCommitEntry {
  hash: string;
  date: string;
  category: ChangelogCategory;
  /** 元の 1 行目サブジェクト（アプリ側独自グルーピング互換） */
  message: string;
  /** プレフィックス除去済みの本文 */
  summary: string;
}

/** タグ単位でまとめた変更履歴リリース */
export interface ChangelogRelease {
  /** バージョン表記（例: `v1.0.0`, `v1.0.0-pre.3`, `開発中 (未リリース)`） */
  version: string;
  /** リリース日（YYYY-MM-DD） */
  date: string;
  /** 当該リリースに含まれるユーザー向けコミット一覧 */
  commits: ChangelogCommitEntry[];
}

/** フラット配列形式のコミットエントリ（`machirun-driver` 等との互換用） */
export interface FlatCommitEntry {
  hash: string;
  date: string;
  subject: string;
  versionTag?: string;
}

/** Git 履歴収集オプション */
export interface CollectGitChangelogOptions {
  cwd?: string;
  limit?: number;
  includeUnreleased?: boolean;
  includePrereleaseTags?: boolean;
  /** 未タグ HEAD 側コミット群に付与する予定リリースバージョン（例: `v1.0.0` または `1.0.0`） */
  pendingReleaseTag?: string;
  /** `pendingReleaseTag` 指定時に見出しへ記載する日付（YYYY-MM-DD、既定: 当日） */
  pendingReleaseDate?: string;
}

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

/** 非掲載とする開発内部プレフィックス */
export const HIDDEN_PREFIXES: ReadonlySet<string> = new Set([
  "dev",
  "chore",
  "ci",
  "test",
  "build",
  "init",
]);

/** 非掲載とする単体ノイズコミット件名 */
export const IGNORED_STANDALONE_SUBJECT =
  /^(?:temp|init|initial(?:\s+commit)?)$/i;

/** カテゴリ分類ルール（ANKRED 5 種規約 + 互換エイリアス） */
export const CATEGORY_RULES: readonly {
  key: ChangelogCategory;
  prefixes: string[];
}[] = [
  { key: "add", prefixes: ["add", "feat", "feature", "new"] },
  {
    key: "change",
    prefixes: ["change", "update", "improve", "refactor", "perf", "style"],
  },
  { key: "fix", prefixes: ["fix", "bugfix", "hotfix"] },
  { key: "remove", prefixes: ["remove", "del", "delete", "clean"] },
];

/** カテゴリ別の Markdown 見出し */
export const CATEGORY_TITLES: readonly [ChangelogCategory, string][] = [
  ["add", "### ✨ 追加"],
  ["change", "### 🛠️ 変更・改善"],
  ["fix", "### 🐛 修正"],
  ["remove", "### 🗑️ 削除"],
  ["other", "### 📝 その他"],
];

/**
 * コミット 1 行目サブジェクトを ANKRED 5 種規約で分類する（非掲載対象なら `null`）
 */
export function classifyCommitSubject(
  subject: string,
): ClassifiedCommit | null {
  const subj = subject.trim();
  if (
    !subj ||
    IGNORED_STANDALONE_SUBJECT.test(subj) ||
    /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(subj)
  ) {
    return null;
  }

  const m = /^([a-zA-Z]+)(?:\([^)]+\))?!?\s*[:：]\s*(.+)$/.exec(subj);
  let category: ChangelogCategory = "other";
  let summary = subj;

  if (m?.[1] && m[2]) {
    const prefix = m[1].toLowerCase();
    if (HIDDEN_PREFIXES.has(prefix)) return null;
    summary = m[2].trim();
    const hit = CATEGORY_RULES.find((r) => r.prefixes.includes(prefix));
    if (hit) category = hit.key;
  }

  return {
    category,
    summary,
    rawSubject: subj,
  };
}

function runGit(args: string[], cwd: string): string | null {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) return null;
  return new TextDecoder().decode(proc.stdout).trim();
}

function formatTodayLocalDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function normalizeTagVersion(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

function compareTagSafely(a: string, b: string): number {
  try {
    return compareSemver(a, b);
  } catch {
    const aStable = !a.includes("-");
    const bStable = !b.includes("-");
    if (aStable !== bStable) return aStable ? 1 : -1;
    return a.localeCompare(b);
  }
}

/**
 * `git log --format=%D` の ref 文字列から最も優先度の高い SemVer タグを抽出する
 *
 * 同一コミットに複数タグ（例: `v1.0.0-pre.4`, `v1.0.0`）が付いている場合は、
 * `compareSemver` で最も高い（安定版優先の）タグを採用する。
 */
export function extractSemverTag(
  refs: string,
  includePrereleaseTags: boolean,
): string | null {
  const pattern = /tag:\s*(?:app-v|v)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g;
  const candidates: string[] = [];

  for (const match of refs.matchAll(pattern)) {
    const rawVer = match[1];
    if (!rawVer) continue;
    if (!includePrereleaseTags && rawVer.includes("-")) continue;
    candidates.push(`v${rawVer}`);
  }

  if (candidates.length === 0) return null;

  let best = candidates[0] as string;
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (candidate && compareTagSafely(candidate, best) > 0) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Git ログからタグ単位でグルーピングされた変更履歴配列を構築する
 */
export function collectGitChangelog(
  options: CollectGitChangelogOptions = {},
): ChangelogRelease[] {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const limit = options.limit ?? 300;
  const includeUnreleased = options.includeUnreleased ?? true;
  const includePrereleaseTags = options.includePrereleaseTags ?? true;
  const pendingTag = options.pendingReleaseTag?.trim()
    ? normalizeTagVersion(options.pendingReleaseTag)
    : null;
  const pendingDate =
    options.pendingReleaseDate?.trim() || formatTodayLocalDate();

  const args = [
    "log",
    "--no-merges",
    ...(limit > 0 ? ["-n", String(limit)] : []),
    "--format=%h%x1f%cs%x1f%D%x1f%s%x1e",
  ];
  const raw = runGit(args, cwd);
  if (!raw) return [];

  const releases: ChangelogRelease[] = [];
  let current: ChangelogRelease | null = null;
  let isCurrentUnreleased = false;

  for (const record of raw.split("\x1e")) {
    const trimmed = record.trim();
    if (!trimmed) continue;

    const parts = trimmed.split("\x1f");
    if (parts.length < 4) continue;

    const hash = (parts[0] ?? "").trim();
    const date = (parts[1] ?? "").trim();
    const refs = (parts[2] ?? "").trim();
    const subject = parts.slice(3).join("\x1f").trim();
    if (!hash || !subject) continue;

    const tagName = extractSemverTag(refs, includePrereleaseTags);
    if (tagName) {
      current = { version: tagName, date, commits: [] };
      isCurrentUnreleased = false;
      releases.push(current);
    } else if (!current) {
      if (pendingTag) {
        current = { version: pendingTag, date: pendingDate, commits: [] };
        isCurrentUnreleased = false;
      } else {
        current = { version: "開発中 (未リリース)", date, commits: [] };
        isCurrentUnreleased = true;
      }
      releases.push(current);
    }

    if (isCurrentUnreleased && !includeUnreleased) {
      continue;
    }

    const classified = classifyCommitSubject(subject);
    if (!classified) continue;

    current.commits.push({
      hash,
      date,
      category: classified.category,
      message: classified.rawSubject,
      summary: classified.summary,
    });
  }

  return releases.filter((rel) => rel.commits.length > 0);
}

/**
 * タグ単位のリリース履歴配列をフラットなコミット配列（`machirun-driver` 互換）へ変換する
 */
export function toFlatChangelogEntries(
  releases: readonly ChangelogRelease[],
): FlatCommitEntry[] {
  const entries: FlatCommitEntry[] = [];
  for (const rel of releases) {
    const bareVersion = rel.version.startsWith("v")
      ? rel.version.slice(1)
      : undefined;
    const isStable = bareVersion !== undefined && !bareVersion.includes("-");

    for (let i = 0; i < rel.commits.length; i++) {
      const c = rel.commits[i];
      if (!c) continue;
      entries.push({
        hash: c.hash,
        date: c.date,
        subject: c.message,
        ...(i === 0 && isStable && bareVersion
          ? { versionTag: bareVersion }
          : {}),
      });
    }
  }
  return entries;
}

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
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      repository?: string | { url?: string };
    };
    const raw =
      typeof pkg.repository === "string"
        ? pkg.repository
        : (pkg.repository?.url ?? "");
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
  const limit = options.limit ?? config?.limit ?? 300;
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

  const outputPath = path.resolve(cwd, outputFile);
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
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "使い方: ank-changelog [オプション]",
        "",
        "オプション:",
        "  --out <FILE>       出力先 Markdown パス（既定: README/CHANGELOG.md）",
        "  --repo-url <URL>   コミットリンク用リポジトリ URL（省略時は package.json / Cargo.toml から自動検出）",
        "  --limit <N>        走査する最大コミット数（既定: 300、0 で無制限）",
        "  --no-pre           プレリリースタグをバージョン見出しから除外",
        "  --no-unreleased    未リリースのコミットを除外",
        "  --json             ファイル出力せず構造化 JSON を標準出力へ出力",
        "  --cwd <DIR>        対象リポジトリディレクトリ（既定: カレントディレクトリ）",
      ].join("\n"),
    );
    return;
  }

  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--no-pre", "--no-unreleased", "--json", "--help", "-h"],
    valueFlags: ["--out", "--repo-url", "--limit", "--cwd"],
  });

  if (parsed.positionals.length > 0) {
    throw new Error(`予期しない位置引数です: ${parsed.positionals.join(" ")}`);
  }

  const cwd = parsed.values.get("--cwd") ?? process.cwd();
  const outputFile = parsed.values.get("--out");
  const repoUrl = parsed.values.get("--repo-url");
  const limit = parseNonNegativeNumberOption(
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
