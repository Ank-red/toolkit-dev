/**
 * Node.js / Bun 互換の軽量 Git 変更履歴コレクタ（`tools/vite.ts` 専用）
 *
 * `Bun.` グローバル API を使わず `node:child_process` の `spawnSync` のみで完結することで、
 * Node.js ベースの Vite ローダー・VS Code 拡張（Svelte Language Server 等）から
 * `@ankred/toolkit-dev/vite` を直接読み込んだ場合でもエラーなく動作させる。
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { classifyCommitSubject, collectCommitsByTag } from "./commitHistory.ts";

/** コミット変更履歴の分類カテゴリ */
export type ViteChangelogCategory =
  "add" | "change" | "fix" | "remove" | "other";

/** 1 コミット分の変更履歴レコード */
export interface ViteChangelogCommitEntry {
  hash: string;
  date: string;
  category: ViteChangelogCategory;
  /** 元の 1 行目サブジェクト */
  message: string;
  /** プレフィックス除去済みの本文 */
  summary: string;
}

/** タグ単位でまとめた変更履歴リリース */
export interface ViteChangelogRelease {
  /** バージョン表記（例: `v1.0.0`, `v1.0.0-pre.3`, `開発中 (未リリース)`） */
  version: string;
  /** リリース日（YYYY-MM-DD） */
  date: string;
  /** 当該リリースに含まれるユーザー向けコミット一覧 */
  commits: ViteChangelogCommitEntry[];
}

/** フラット配列形式のコミットエントリ */
export interface ViteFlatCommitEntry {
  hash: string;
  date: string;
  subject: string;
  versionTag?: string;
}

/** Node 安全 Git 履歴収集オプション */
export interface CollectNodeSafeGitChangelogOptions {
  cwd?: string;
  limit?: number;
  includeUnreleased?: boolean;
  includePrereleaseTags?: boolean;
  pendingReleaseTag?: string;
  pendingReleaseDate?: string;
}

function runNodeGit(args: string[], cwd: string): string | null {
  const proc = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (proc.error || proc.status !== 0) return null;
  return (proc.stdout ?? "").trim();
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

/**
 * 純粋 Node.js (`spawnSync`) で Git ログからタグ単位の変更履歴配列を収集する
 */
export function collectNodeSafeGitChangelog(
  options: CollectNodeSafeGitChangelogOptions = {},
): ViteChangelogRelease[] {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const limit = options.limit ?? 300;
  const includeUnreleased = options.includeUnreleased ?? true;
  const includePrereleaseTags = options.includePrereleaseTags ?? true;
  const pendingTag = options.pendingReleaseTag?.trim()
    ? normalizeTagVersion(options.pendingReleaseTag)
    : null;
  const pendingDate =
    options.pendingReleaseDate?.trim() || formatTodayLocalDate();

  const releases: ViteChangelogRelease[] = [];
  for (const range of collectCommitsByTag((args) => runNodeGit(args, cwd), {
    includePrereleaseTags,
    limit,
  })) {
    let version: string;
    let date: string;
    if (range.version) {
      version = range.version;
      date = range.date;
    } else if (pendingTag) {
      version = pendingTag;
      date = pendingDate;
    } else if (includeUnreleased) {
      version = "開発中 (未リリース)";
      date = range.date;
    } else {
      continue;
    }

    const commits: ViteChangelogCommitEntry[] = [];
    for (const commit of range.commits) {
      const classified = classifyCommitSubject(commit.subject);
      if (!classified) continue;
      commits.push({
        hash: commit.hash,
        date: commit.date,
        category: classified.category,
        message: classified.rawSubject,
        summary: classified.summary,
      });
    }
    releases.push({ version, date, commits });
  }

  return releases.filter((rel) => rel.commits.length > 0);
}

/**
 * タグ単位のリリース履歴配列をフラットなコミット配列へ変換する
 */
export function toFlatNodeSafeEntries(
  releases: readonly ViteChangelogRelease[],
): ViteFlatCommitEntry[] {
  const entries: ViteFlatCommitEntry[] = [];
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
