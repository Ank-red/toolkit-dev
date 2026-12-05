#!/usr/bin/env bun
/**
 * ANKRED 共通リリースノート生成ツール (`ank-release-notes`)
 *
 * 使い方:
 *   ank-release-notes [--tag <ref>] [--prev-tag <ref>] [--intro <text>] [--footer <text>] [--limit <n>] [--cwd <dir>]
 *   ank-release-notes --check-prerelease <tag>
 */

import path from "node:path";
import { loadToolkitDevConfig } from "./config.ts";

/** コミットの 1 行情報 */
export interface ReleaseCommit {
  hash: string;
  subject: string;
}

/** リリースノート生成オプション */
export interface FormatReleaseNotesOptions {
  intro?: string;
  footer?: string;
}

type CategoryKey = "add" | "change" | "fix" | "remove" | "other";

const HIDDEN_PREFIXES = new Set(["dev", "chore", "ci", "test", "build"]);

const CATEGORY_RULES: readonly { key: CategoryKey; prefixes: string[] }[] = [
  { key: "add", prefixes: ["add", "feat", "feature", "new"] },
  {
    key: "change",
    prefixes: ["change", "update", "improve", "refactor", "perf", "style"],
  },
  { key: "fix", prefixes: ["fix", "bugfix", "hotfix"] },
  { key: "remove", prefixes: ["remove", "del", "delete", "clean"] },
];

const CATEGORY_TITLES: readonly [CategoryKey, string][] = [
  ["add", "### ✨ 追加"],
  ["change", "### 🛠️ 変更・改善"],
  ["fix", "### 🐛 修正"],
  ["remove", "### 🗑️ 削除"],
  ["other", "### 📝 その他"],
];

/**
 * タグ名がプレリリースチャネルを示すかを判定する
 *
 * 単純なハイフン有無ではなく、明示的なプレリリース識別子
 * (`pre` / `alpha` / `beta` / `rc` / `canary` / `nightly` / `dev`) のみを対象とする。
 */
export function isPrereleaseTag(tag: string): boolean {
  return /-(?:pre|alpha|beta|rc|canary|nightly|dev)(?:[.-][0-9A-Za-z.-]*)?$/i.test(
    tag.trim(),
  );
}

/**
 * `hash|subject` 形式の複数行文字列をコミット配列へパースする
 */
export function parseCommitLines(input: string): ReleaseCommit[] {
  const commits: ReleaseCommit[] = [];
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const sepIdx = line.indexOf("|");
    if (sepIdx < 0) continue;
    const hash = line.slice(0, sepIdx).trim();
    const subject = line.slice(sepIdx + 1).trim();
    if (!hash || !subject) continue;
    commits.push({ hash, subject });
  }
  return commits;
}

/**
 * コミット配列をプレフィックス規約に従って分類し、Markdown 形式のリリースノートを生成する
 */
export function formatReleaseNotes(
  commits: readonly ReleaseCommit[],
  options: FormatReleaseNotesOptions = {},
): string {
  const groups: Record<CategoryKey, string[]> = {
    add: [],
    change: [],
    fix: [],
    remove: [],
    other: [],
  };

  for (const { hash, subject } of commits) {
    const subj = subject.trim();
    if (
      !subj ||
      /^temp$/i.test(subj) ||
      /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(subj)
    ) {
      continue;
    }

    const m = /^([a-zA-Z]+)(?:\([^)]+\))?\s*[:：]\s*(.+)$/.exec(subj);
    let key: CategoryKey = "other";
    let msg = subj;

    if (m?.[1] && m[2]) {
      const prefix = m[1].toLowerCase();
      if (HIDDEN_PREFIXES.has(prefix)) continue;
      msg = m[2].trim();
      const hit = CATEGORY_RULES.find((r) => r.prefixes.includes(prefix));
      if (hit) key = hit.key;
    }

    groups[key].push(`- ${msg} (\`${hash}\`)`);
  }

  const out: string[] = [];
  if (options.intro?.trim()) {
    out.push(options.intro.trim(), "");
  }

  for (const [key, title] of CATEGORY_TITLES) {
    if (groups[key].length > 0) {
      out.push(title, ...groups[key], "");
    }
  }

  if (options.footer?.trim()) {
    out.push(options.footer.trim());
  }

  return out.join("\n").trim();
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

/**
 * Git リポジトリの直前タグとの差分からリリースノート Markdown を生成する
 */
export function generateReleaseNotesFromGit(options: {
  cwd: string;
  tag?: string;
  prevTag?: string;
  intro?: string;
  footer?: string;
  limit?: number;
}): string {
  const cwd = path.resolve(options.cwd);
  const config = loadToolkitDevConfig(cwd).releaseNotes;
  const targetRef = options.tag?.trim() || "HEAD";
  const resolvedRef = targetRef === "HEAD" ? "HEAD" : `${targetRef}^{commit}`;

  let prevTag = options.prevTag?.trim() || "";
  if (!prevTag) {
    prevTag =
      runGit(["describe", "--tags", "--abbrev=0", `${resolvedRef}^`], cwd) ??
      "";
  }

  const limit = options.limit ?? 20;
  const logArgs = prevTag
    ? [
        "log",
        "--no-merges",
        `${prevTag}..${resolvedRef}`,
        "--pretty=format:%h|%s",
      ]
    : [
        "log",
        "--no-merges",
        "-n",
        String(limit),
        resolvedRef,
        "--pretty=format:%h|%s",
      ];

  const raw = runGit(logArgs, cwd) ?? "";
  const commits = parseCommitLines(raw);

  return formatReleaseNotes(commits, {
    intro: options.intro ?? config?.intro,
    footer: options.footer ?? config?.footer,
  });
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx < 0) return undefined;
  return args[idx + 1];
}

/**
 * CLI 引数をパースしてリリースノート生成またはプレリリース判定を実行する
 */
export function runReleaseNotesCli(argv: string[]): void {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "使い方:",
        "  ank-release-notes [--tag <ref>] [--prev-tag <ref>] [--intro <text>] [--footer <text>] [--limit <n>] [--cwd <dir>]",
        "  ank-release-notes --check-prerelease <tag>",
      ].join("\n"),
    );
    return;
  }

  const checkPre = getFlagValue(argv, "--check-prerelease");
  if (checkPre !== undefined) {
    console.log(isPrereleaseTag(checkPre) ? "true" : "false");
    return;
  }

  const cwd = getFlagValue(argv, "--cwd") ?? process.cwd();
  const tag = getFlagValue(argv, "--tag");
  const prevTag = getFlagValue(argv, "--prev-tag");
  const intro = getFlagValue(argv, "--intro");
  const footer = getFlagValue(argv, "--footer");
  const limitRaw = getFlagValue(argv, "--limit");
  const limit = limitRaw ? Number(limitRaw) : undefined;

  const body = generateReleaseNotesFromGit({
    cwd,
    tag,
    prevTag,
    intro,
    footer,
    limit: limit && Number.isFinite(limit) ? limit : undefined,
  });

  console.log(body);
}

if (import.meta.main) {
  try {
    runReleaseNotesCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[release-notes][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
