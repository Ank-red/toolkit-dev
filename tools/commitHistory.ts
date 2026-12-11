/**
 * コミット履歴の分類とタグ単位の範囲収集（`changelog.ts` / `viteChangelog.ts` 共通のコア層）
 *
 * `Bun.` グローバル API に依存せず、Git の実行は呼び出し側から関数で受け取る。
 * そのため Node.js 互換サブパス（`@ankred/toolkit-dev/vite`）からも安全に利用できる。
 */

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

  return { category, summary, rawSubject: subj };
}

/**
 * SemVer として比較し、比較できない場合は安定版優先・文字列順で比較する
 */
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

/**
 * タグ名（`v1.2.3` / `app-v1.2.3` / `1.2.3`）を `v` 付きバージョンへ正規化する（対象外は `null`）
 */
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

/**
 * `git log --format=%D` のデコレーション文字列から最も高い SemVer タグを抽出する
 */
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

/**
 * HEAD から到達できる SemVer タグごとに「直前のタグ..タグ」の範囲でコミットを収集する
 *
 * タグの付いたコミット自身を `--no-merges` で除外しても範囲の境界として機能するため、
 * `prime` マージ時に CI がマージコミットへ付けるプレリリースタグも正しく区切りになる。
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

  const bestByCommit = new Map<string, string>();
  for (const line of refsRaw.split(/\r?\n/)) {
    const [name, objectId, peeledId] = line.split("\x1f");
    if (!name) continue;
    const version = normalizeSemverTagName(name, options.includePrereleaseTags);
    const commitId = (peeledId?.trim() || objectId?.trim()) ?? "";
    if (!version || !commitId) continue;
    const current = bestByCommit.get(commitId);
    if (!current || compareTagSafely(version, current) > 0) {
      bestByCommit.set(commitId, version);
    }
  }

  const tags = [...bestByCommit.entries()]
    .map(([commit, version]) => ({ commit, version }))
    .sort((a, b) => compareTagSafely(a.version, b.version));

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
    ranges.push({ version: tag.version, date, commits: logRange(range) });
    prevCommit = tag.commit;
  }
  const headCommits = logRange(prevCommit ? `${prevCommit}..HEAD` : "HEAD");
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
