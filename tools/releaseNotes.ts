#!/usr/bin/env bun
/**
 * ANKRED 共通リリースノート生成ツール (`ank-release-notes`)
 *
 * 使い方:
 *   ank-release-notes [--tag <ref>] [--prev-tag <ref>] [--intro <text>] [--footer <text>] [--limit <n>] [--no-stable-range] [--cwd <dir>]
 *   ank-release-notes --check-prerelease <tag>
 */

import path from "node:path";
import {
  CATEGORY_TITLES,
  type ChangelogCategory,
  classifyCommitSubject,
} from "./changelog.ts";
import { parseCliArgs, parseNonNegativeNumberOption } from "./cliArgs.ts";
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
  const groups: Record<ChangelogCategory, string[]> = {
    add: [],
    change: [],
    fix: [],
    remove: [],
    other: [],
  };

  for (const { hash, subject } of commits) {
    const classified = classifyCommitSubject(subject);
    if (!classified) continue;
    groups[classified.category].push(`- ${classified.summary} (\`${hash}\`)`);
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

/**
 * 安定版タグ（`vX.Y.Z`）に対して直前の安定版タグを一覧から解決する
 */
export function resolvePreviousStableTag(
  targetTag: string,
  mergedTagsSortedDesc: readonly string[],
): string | null {
  const cleanTarget = targetTag.trim();
  if (!/^v\d+\.\d+\.\d+$/.test(cleanTarget)) {
    return null;
  }
  for (const raw of mergedTagsSortedDesc) {
    const tag = raw.trim();
    if (!tag || tag === cleanTarget) continue;
    if (/^v\d+\.\d+\.\d+$/.test(tag)) {
      return tag;
    }
  }
  return null;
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
  stableRange?: boolean;
}): string {
  const cwd = path.resolve(options.cwd);
  const config = loadToolkitDevConfig(cwd).releaseNotes;
  const targetRef = options.tag?.trim() || "HEAD";
  const resolvedRef =
    targetRef === "HEAD"
      ? "HEAD"
      : runGit(["rev-parse", "--verify", `${targetRef}^{commit}`], cwd)
        ? `${targetRef}^{commit}`
        : "HEAD";

  let prevTag = options.prevTag?.trim() || "";
  let isFirstStableRelease = false;

  if (
    !prevTag &&
    options.stableRange !== false &&
    targetRef !== "HEAD" &&
    !isPrereleaseTag(targetRef)
  ) {
    const mergedRaw =
      runGit(["tag", "--merged", resolvedRef, "--sort=-v:refname"], cwd) ?? "";
    const stablePrev = resolvePreviousStableTag(
      targetRef,
      mergedRaw.split(/\r?\n/),
    );
    if (stablePrev) {
      prevTag = stablePrev;
    } else if (/^v\d+\.\d+\.\d+$/.test(targetRef)) {
      // 初回安定版タグ（過去の安定版が 0 件）の場合は直前 pre タグへフォールバックせず全履歴を対象にする
      isFirstStableRelease = true;
    }
  }

  if (!prevTag && !isFirstStableRelease) {
    prevTag =
      runGit(["describe", "--tags", "--abbrev=0", `${resolvedRef}^`], cwd) ??
      "";
  }

  const limit = options.limit ?? (isFirstStableRelease ? 0 : 20);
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
        ...(limit > 0 ? ["-n", String(limit)] : []),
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

/**
 * CLI 引数をパースしてリリースノート生成またはプレリリース判定を実行する
 */
export function runReleaseNotesCli(argv: string[]): void {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "使い方:",
        "  ank-release-notes [--tag <ref>] [--prev-tag <ref>] [--intro <text>] [--footer <text>] [--limit <n>] [--no-stable-range] [--cwd <dir>]",
        "  ank-release-notes --check-prerelease <tag>",
      ].join("\n"),
    );
    return;
  }

  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--no-stable-range", "--help", "-h"],
    valueFlags: [
      "--check-prerelease",
      "--cwd",
      "--tag",
      "--prev-tag",
      "--intro",
      "--footer",
      "--limit",
    ],
  });

  if (parsed.positionals.length > 0) {
    throw new Error(`予期しない位置引数です: ${parsed.positionals.join(" ")}`);
  }

  const checkPre = parsed.values.get("--check-prerelease");
  if (checkPre !== undefined) {
    process.stdout.write(`${isPrereleaseTag(checkPre) ? "true" : "false"}\n`);
    return;
  }

  const cwd = parsed.values.get("--cwd") ?? process.cwd();
  const tag = parsed.values.get("--tag");
  const prevTag = parsed.values.get("--prev-tag");
  const intro = parsed.values.get("--intro");
  const footer = parsed.values.get("--footer");
  const limit = parseNonNegativeNumberOption(
    parsed.values.get("--limit"),
    "--limit",
  );
  const stableRange = !parsed.flags.has("--no-stable-range");

  const body = generateReleaseNotesFromGit({
    cwd,
    tag,
    prevTag,
    intro,
    footer,
    limit,
    stableRange,
  });

  if (body.trim().length > 0) {
    process.stdout.write(`${body}\n`);
  }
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
