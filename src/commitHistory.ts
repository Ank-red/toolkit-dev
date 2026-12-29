/**
 * コミット履歴の分類とタグ単位の範囲収集（`changelog.ts` / `vite.ts` 共通のコア層）
 *
 * `Bun.` グローバル API に依存せず、`node:child_process` の `spawnSync` のみで完結する。 そのため
 * Node.js 互換サブパス（`@ankred/toolkit-dev/vite`）からも安全に利用できる。
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { compareSemver } from "./semver.ts";

/** コミット変更履歴の分類カテゴリ */
export type ChangelogCategory = "add" | "change" | "fix" | "remove" | "other";

/** 分類済みコミット情報 */
export interface ClassifiedCommit {
  category: ChangelogCategory;
  summary: string;
  rawSubject: string;
}

/** 非掲載とする開発内部プレフィックス */
export const HIDDEN_PREFIXES: ReadonlySet<string> = new Set([
  "dev",
  "chore",
  "ci",
  "test",
  "build",
  "init",
  "temp",
  "wip",
]);

/** 非掲載とする単体ノイズコミット件名（末尾のコロン・句読点のみの揺れを含む） */
export const IGNORED_STANDALONE_SUBJECT =
  /^(?:temp|wip|init|initial(?:\s+commit)?)\s*[:：.。]?$/i;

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

/** コミット 1 行目サブジェクトを ANKRED 5 種規約で分類する（非掲載対象なら `null`） */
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

  return { category, summary, rawSubject: subj };
}

/**
 * リポジトリ URL 表記（`git+https://`, `github:Owner/Repo#ref`,
 * `git@host:Owner/Repo.git`, `ssh://...`）を標準 HTTPS URL へ正規化する
 */
export function normalizeRepositoryUrl(rawRepoUrl: string): string {
  let normalized = rawRepoUrl.trim();
  if (!normalized) return "";

  normalized = normalized.replace(/^git\+/, "");

  const ghShort = /^github:([^/\s#]+)\/([^/\s#]+?)(?:\.git)?(?:#.*)?$/i.exec(
    normalized,
  );
  if (ghShort?.[1] && ghShort[2]) {
    return `https://github.com/${ghShort[1]}/${ghShort[2]}`;
  }

  const scpSsh = /^git@([^:\s/]+):([^/\s#]+)\/([^/\s#]+?)(?:\.git)?\/?$/i.exec(
    normalized,
  );
  if (scpSsh?.[1] && scpSsh[2] && scpSsh[3]) {
    return `https://${scpSsh[1]}/${scpSsh[2]}/${scpSsh[3]}`;
  }

  const protoSsh =
    /^ssh:\/\/(?:[^@\s/]+@)?([^/\s]+)\/([^/\s#]+)\/([^/\s#]+?)(?:\.git)?\/?$/i.exec(
      normalized,
    );
  if (protoSsh?.[1] && protoSsh[2] && protoSsh[3]) {
    return `https://${protoSsh[1]}/${protoSsh[2]}/${protoSsh[3]}`;
  }

  return normalized
    .replace(/#.*$/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
}

/** SemVer として比較し、比較できない場合は安定版優先・文字列順で比較する */
export function compareTagSafely(a: string, b: string): number {
  try {
    return compareSemver(a, b);
  } catch {
    const aStable = !a.includes("-");
    const bStable = !b.includes("-");
    if (aStable !== bStable) return aStable ? 1 : -1;
    return a.localeCompare(b);
  }
}

const SEMVER_TAG_NAME_RE = /^(?:app-v|v)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/** タグ名（`v1.2.3` / `app-v1.2.3` / `1.2.3`）を `v` 付きバージョンへ正規化する（対象外は `null`） */
export function normalizeSemverTagName(
  tagName: string,
  includePrereleaseTags: boolean,
): string | null {
  const m = SEMVER_TAG_NAME_RE.exec(tagName.trim());
  const raw = m?.[1];
  if (!raw) return null;
  if (!includePrereleaseTags && raw.includes("-")) return null;
  return `v${raw}`;
}

/** `git log --format=%D` のデコレーション文字列から最も高い SemVer タグを抽出する */
export function extractSemverTag(
  refs: string,
  includePrereleaseTags: boolean,
): string | null {
  const pattern = /tag:\s*(?:app-v|v)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g;
  let best: string | null = null;
  for (const match of refs.matchAll(pattern)) {
    const rawVer = match[1];
    if (!rawVer) continue;
    if (!includePrereleaseTags && rawVer.includes("-")) continue;
    const candidate = `v${rawVer}`;
    if (best === null || compareTagSafely(candidate, best) > 0) {
      best = candidate;
    }
  }
  return best;
}

/** 範囲収集で得た 1 コミット */
export interface RangeCommit {
  hash: string;
  date: string;
  subject: string;
}

/** タグ 1 つ分（または未タグの HEAD 側）のコミット範囲 */
export interface TagRange {
  /** `v` 付きバージョン。未タグの HEAD 側は `null` */
  version: string | null;
  /** タグが指すコミットの日付（未タグ側は先頭コミットの日付、コミットなしは空文字） */
  date: string;
  /** 新しい順のコミット（マージコミットを除く） */
  commits: RangeCommit[];
}

/** Git 実行関数（成功時は標準出力、失敗時は `null`） */
export type GitRunner = (args: string[]) => string | null;

function parseRangeLog(raw: string | null): RangeCommit[] {
  if (!raw) return [];
  const commits: RangeCommit[] = [];
  for (const record of raw.split("\x1e")) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const [hash, date, ...rest] = trimmed.split("\x1f");
    const subject = rest.join("\x1f").trim();
    if (!hash?.trim() || !subject) continue;
    commits.push({ hash: hash.trim(), date: (date ?? "").trim(), subject });
  }
  return commits;
}

function collectSortedSemverTags(
  refsRaw: string,
  includePrereleaseTags: boolean,
): Array<{ commit: string; version: string }> {
  const bestByCommit = new Map<string, string>();
  for (const line of refsRaw.split(/\r?\n/)) {
    const [name, objectId, peeledId] = line.split("\x1f");
    if (!name) continue;
    const version = normalizeSemverTagName(name, includePrereleaseTags);
    const commitId = (peeledId?.trim() || objectId?.trim()) ?? "";
    if (!version || !commitId) continue;
    const current = bestByCommit.get(commitId);
    if (!current || compareTagSafely(version, current) > 0) {
      bestByCommit.set(commitId, version);
    }
  }

  return [...bestByCommit.entries()]
    .map(([commit, version]) => ({ commit, version }))
    .sort((a, b) => compareTagSafely(a.version, b.version));
}

/**
 * HEAD から到達できる SemVer タグごとに「直前のタグ..タグ」の範囲でコミットを収集する
 *
 * タグの付いたコミット自身を `--no-merges` で除外しても範囲の境界として機能するため、 `prime` マージ時に CI
 * がマージコミットへ付けるプレリリースタグも正しく区切りになる。
 *
 * - 同じコミットに複数のタグがある場合は最も高いバージョン（安定版優先）を採用する
 * - 戻り値は新しい順（先頭が未タグの HEAD 側）
 * - `limit` が 1 以上なら新しい順にその件数までコミットを含める
 */
export function collectCommitsByTag(
  runGit: GitRunner,
  options: { includePrereleaseTags: boolean; limit: number },
): TagRange[] {
  const refsRaw =
    runGit([
      "for-each-ref",
      "--merged=HEAD",
      "--format=%(refname:short)%1f%(objectname)%1f%(*objectname)",
      "refs/tags",
    ]) ?? "";

  const tags = collectSortedSemverTags(refsRaw, options.includePrereleaseTags);

  const logRange = (range: string): RangeCommit[] =>
    parseRangeLog(
      runGit([
        "log",
        "--no-merges",
        "--format=%h%x1f%cs%x1f%s%x1e",
        "--end-of-options",
        range,
        "--",
      ]),
    );

  const ranges: TagRange[] = [];
  const seenHashes = new Set<string>();
  const dedupeCommits = (commits: RangeCommit[]): RangeCommit[] =>
    commits.filter((c) => {
      if (seenHashes.has(c.hash)) return false;
      seenHashes.add(c.hash);
      return true;
    });
  let prevCommit: string | null = null;
  for (const tag of tags) {
    const range = prevCommit ? `${prevCommit}..${tag.commit}` : tag.commit;
    const date =
      runGit([
        "log",
        "-1",
        "--format=%cs",
        "--end-of-options",
        tag.commit,
        "--",
      ])?.trim() ?? "";
    ranges.push({
      version: tag.version,
      date,
      commits: dedupeCommits(logRange(range)),
    });
    prevCommit = tag.commit;
  }
  const headCommits = dedupeCommits(
    logRange(prevCommit ? `${prevCommit}..HEAD` : "HEAD"),
  );
  ranges.push({
    version: null,
    date: headCommits[0]?.date ?? "",
    commits: headCommits,
  });

  const newestFirst = ranges.reverse();
  if (options.limit > 0) {
    let remaining = options.limit;
    for (const range of newestFirst) {
      range.commits = range.commits.slice(0, Math.max(0, remaining));
      remaining -= range.commits.length;
    }
  }
  return newestFirst;
}

/** 1 コミット分の変更履歴レコード */
export interface ChangelogCommitEntry {
  hash: string;
  date: string;
  category: ChangelogCategory;
  /** 元の 1 行目サブジェクト */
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

/** フラット配列形式のコミットエントリ */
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
  /**
   * 非 Git ディレクトリや Git 実行失敗時に例外を送出するか（既定: `true`） `false` を指定すると Vite
   * ビルド注入向けに空配列へ安全フォールバックする
   */
  strict?: boolean;
}

interface GitRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

function runGitRaw(args: string[], cwd: string): GitRunResult {
  const proc = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: proc.status,
    stdout: typeof proc.stdout === "string" ? proc.stdout : "",
    stderr: typeof proc.stderr === "string" ? proc.stderr : "",
    error: proc.error,
  };
}

function formatGitError(res: GitRunResult): string {
  if (res.error) return res.error.message;
  const stderr = res.stderr.trim();
  if (stderr) return stderr;
  return `exitCode=${String(res.status)}`;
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

function verifyStrictGitHead(cwd: string): "ready" | "unborn" {
  const workTreeRes = runGitRaw(["rev-parse", "--is-inside-work-tree"], cwd);
  if (
    workTreeRes.error ||
    workTreeRes.status !== 0 ||
    workTreeRes.stdout.trim() !== "true"
  ) {
    throw new Error(
      `Git リポジトリの確認に失敗しました: ${formatGitError(workTreeRes)}`,
    );
  }

  const headRes = runGitRaw(
    ["rev-parse", "--verify", "--quiet", "--end-of-options", "HEAD"],
    cwd,
  );
  if (headRes.error) {
    throw new Error(
      `Git HEAD の確認に失敗しました: ${formatGitError(headRes)}`,
    );
  }
  if (headRes.status !== 0) {
    // 未コミットの空リポジトリ（unborn HEAD）のみ空配列を返し、それ以外の実エラーは送出する
    const symbolicRes = runGitRaw(
      ["symbolic-ref", "--quiet", "--end-of-options", "HEAD"],
      cwd,
    );
    if (
      !symbolicRes.error &&
      symbolicRes.status === 0 &&
      symbolicRes.stdout.trim().startsWith("refs/heads/") &&
      headRes.stderr.trim() === ""
    ) {
      return "unborn";
    }
    throw new Error(
      `Git HEAD の確認に失敗しました: ${formatGitError(headRes)}`,
    );
  }
  return "ready";
}

function resolveRangeReleaseHeading(params: {
  range: TagRange;
  pendingTag: string | null;
  pendingDate: string;
  includeUnreleased: boolean;
}): { version: string; date: string } | null {
  const { range, pendingTag, pendingDate, includeUnreleased } = params;
  if (range.version) {
    return { version: range.version, date: range.date };
  }
  if (pendingTag) {
    return { version: pendingTag, date: pendingDate };
  }
  if (includeUnreleased) {
    return { version: "開発中 (未リリース)", date: range.date };
  }
  return null;
}

function createChangelogGitRunner(cwd: string, strict: boolean): GitRunner {
  return (args) => {
    const res = runGitRaw(args, cwd);
    if (res.error || res.status !== 0) {
      if (strict) {
        throw new Error(
          `git ${args[0] ?? ""} の実行に失敗しました: ${formatGitError(res)}`,
        );
      }
      return null;
    }
    return res.stdout.trim();
  };
}

function collectClassifiedRangeCommits(
  rawCommits: readonly RangeCommit[],
  maxRemaining: number,
): ChangelogCommitEntry[] {
  const commits: ChangelogCommitEntry[] = [];
  for (const commit of rawCommits) {
    if (commits.length >= maxRemaining) break;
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
  return commits;
}

/** Git ログからタグ単位でグルーピングされた変更履歴配列を構築する（Node.js / Bun 両対応） */
export function collectGitChangelog(
  options: CollectGitChangelogOptions = {},
): ChangelogRelease[] {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const limit = options.limit ?? 300;
  const strict = options.strict ?? true;

  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error(
      `limit には 0 以上の整数を指定してください: ${String(limit)}`,
    );
  }

  const includeUnreleased = options.includeUnreleased ?? true;
  const includePrereleaseTags = options.includePrereleaseTags ?? true;
  const pendingTag = options.pendingReleaseTag?.trim()
    ? normalizeTagVersion(options.pendingReleaseTag)
    : null;
  const pendingDate =
    options.pendingReleaseDate?.trim() || formatTodayLocalDate();

  if (strict && verifyStrictGitHead(cwd) === "unborn") {
    return [];
  }

  const runGit = createChangelogGitRunner(cwd, strict);
  const releases: ChangelogRelease[] = [];
  let remainingClassified = limit > 0 ? limit : Number.POSITIVE_INFINITY;

  for (const range of collectCommitsByTag(runGit, {
    includePrereleaseTags,
    limit: 0,
  })) {
    const heading = resolveRangeReleaseHeading({
      range,
      pendingTag,
      pendingDate,
      includeUnreleased,
    });
    if (!heading) continue;

    const commits = collectClassifiedRangeCommits(
      range.commits,
      remainingClassified,
    );
    remainingClassified -= commits.length;
    if (commits.length > 0) {
      releases.push({ ...heading, commits });
    }
    if (remainingClassified <= 0) break;
  }

  return releases;
}

/** タグ単位のリリース履歴配列をフラットなコミット配列へ変換する */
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
