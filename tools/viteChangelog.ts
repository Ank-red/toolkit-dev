/**
 * Node.js / Bun 互換の軽量 Git 変更履歴コレクタ（`tools/vite.ts` 専用）
 *
 * `Bun.` グローバル API を使わず `node:child_process` の `spawnSync` のみで完結することで、
 * Node.js ベースの Vite ローダー・VS Code 拡張（Svelte Language Server 等）から
 * `@ankred/toolkit-dev/vite` を直接読み込んだ場合でもエラーなく動作させる。
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { compareSemver } from "./semver.ts";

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

const HIDDEN_PREFIXES: ReadonlySet<string> = new Set([
  "dev",
  "chore",
  "ci",
  "test",
  "build",
  "init",
]);

const IGNORED_STANDALONE_SUBJECT = /^(?:temp|init|initial(?:\s+commit)?)$/i;

const CATEGORY_RULES: readonly {
  key: ViteChangelogCategory;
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

function classifySubject(subject: string): {
  category: ViteChangelogCategory;
  summary: string;
  rawSubject: string;
} | null {
  const subj = subject.trim();
  if (
    !subj ||
    IGNORED_STANDALONE_SUBJECT.test(subj) ||
    /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(subj)
  ) {
    return null;
  }

  const m = /^([a-zA-Z]+)(?:\([^)]+\))?!?\s*[:：]\s*(.+)$/.exec(subj);
  let category: ViteChangelogCategory = "other";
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

function extractSemverTag(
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

  const args = [
    "log",
    "--no-merges",
    ...(limit > 0 ? ["-n", String(limit)] : []),
    "--format=%h%x1f%cs%x1f%D%x1f%s%x1e",
  ];
  const raw = runNodeGit(args, cwd);
  if (!raw) return [];

  const releases: ViteChangelogRelease[] = [];
  let current: ViteChangelogRelease | null = null;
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

    const classified = classifySubject(subject);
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
