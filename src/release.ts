#!/usr/bin/env bun
/**
 * ANKRED 共通 SemVer リリース自動化ツール (`ank-release`)
 *
 * 使い方: ank-release <major|minor|patch|pre|release> [--pre] [--pre-tag <tag>]
 * [--tag] [--dry-run] [--skip-check] [--no-push] [--cwd <dir>]
 *
 * 機能:
 *
 * 1. 未コミット変更の巻き込みを防ぐクリーンツリー検査（事前検証後・事後整形後の Fail-Closed 検証含む）
 * 2. プロジェクト構成（Bun / Tauri / Pure Rust）に応じた事前検証ゲート自動実行
 * 3. Package.json / src-tauri/tauri.conf.json / src-tauri/Cargo.toml / Cargo.toml
 *    / Cargo.lock の一括同期
 * 4. 既存タグ重複チェック・Tauri Updater pubkey 未設定警告・注釈付きタグ作成＆原子的 push
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateChangelogFile } from "./changelog.ts";
import { hasHelpFlag, parseCliArgs } from "./cliArgs.ts";
import { loadToolkitDevConfig } from "./config.ts";
import type { ReleaseConfig } from "./config.ts";
import { captureFileSnapshots, restoreFileSnapshots } from "./fileSnapshot.ts";
import type { FileSnapshot } from "./fileSnapshot.ts";
import {
  assertAllowedReleaseBranch,
  createAnnotatedTag,
  DEFAULT_ALLOWED_RELEASE_BRANCHES,
  ensureAttachedBranch,
  ensureCleanWorkingTree,
  ensureNoLocalTag,
  ensureNoRemoteTag,
  formatBumpCompletionMessages,
  isAllowedReleaseBranch,
  isGitTracked,
  listDirtyWorkingTreePaths,
  normalizePosixPath,
  parseLtsBranchMajor,
  pushHead,
  pushHeadAndTagAtomically,
  runCmd,
  unstageFilesQuietly,
} from "./releaseGit.ts";
import type { ReleaseBranchInfo } from "./releaseGit.ts";
import {
  assertValidPreTag,
  computeNextVersion,
  parseSemver,
  resolveSafeRepoPath,
} from "./semver.ts";
import type { BumpCommand, ParsedVersion } from "./semver.ts";
import {
  assertConsistentVersions,
  assertNoPrimeBranchDependencies,
  detectVersionTargets,
  readCargoPackageField,
  readCurrentVersion,
  replaceCargoTomlVersion,
  replaceJsonTopLevelVersion,
  resolveCargoLockPath,
} from "./versionFiles.ts";
import type { DetectedVersionTargets } from "./versionFiles.ts";

export {
  assertAllowedReleaseBranch,
  assertConsistentVersions,
  captureFileSnapshots,
  computeNextVersion,
  DEFAULT_ALLOWED_RELEASE_BRANCHES,
  detectVersionTargets,
  isAllowedReleaseBranch,
  parseLtsBranchMajor,
  parseSemver,
  readCargoPackageField,
  replaceCargoTomlVersion,
  replaceJsonTopLevelVersion,
  resolveCargoLockPath,
  restoreFileSnapshots,
};
export type {
  BumpCommand,
  DetectedVersionTargets,
  FileSnapshot,
  ParsedVersion,
  ReleaseBranchInfo,
};

/** リリース実行オプション */
export interface ReleaseOptions {
  /** 実行するリリースサブコマンド */
  command: BumpCommand;
  /** 対象リポジトリのルートディレクトリ */
  cwd: string;
  /** プレリリース識別子（`pre` / `alpha` / `beta` / `rc` 等） */
  preTag?: string;
  /** Major / minor / patch の繰り上げ先をプレリリース（`-<tag>.1`）として開始する */
  startPrerelease?: boolean;
  /** バンプコマンド成功時に注釈付きタグを作成し、push 時はコミットと原子的に送信する */
  tag?: boolean;
  /** ファイル変更・コミット・タグ作成・push を行わず確認のみ行う */
  dryRun: boolean;
  /** 事前・事後検証ゲートをスキップする */
  skipCheck: boolean;
  /** Origin への push をスキップする */
  noPush: boolean;
}

const VALID_COMMANDS: readonly BumpCommand[] = [
  "major",
  "minor",
  "patch",
  "pre",
  "release",
];

/** 事前検証ステップ定義 */
export interface PreflightStep {
  cmd: string[];
  cwd: string;
}

/** プロジェクト構成に応じた事前検証コマンド一覧を構築する */
export function buildPreflightSteps(
  cwd: string,
  targets: DetectedVersionTargets,
  config?: ReleaseConfig,
): PreflightStep[] {
  if (config?.preflight) {
    return config.preflight.map((cmd) => ({ cmd, cwd }));
  }

  const steps: PreflightStep[] = [];

  if (config?.preflightBefore) {
    for (const cmd of config.preflightBefore) {
      steps.push({ cmd, cwd });
    }
  }

  if (targets.packageJsonPath) {
    const pkg = JSON.parse(readFileSync(targets.packageJsonPath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    const scripts = pkg.scripts ?? {};
    if (scripts["check"]) {
      steps.push({ cmd: ["bun", "run", "check"], cwd });
    }
    if (scripts["test"]) {
      steps.push({ cmd: ["bun", "run", "test"], cwd });
    }
  }

  if (targets.cargoTomlPath && targets.cargoDir) {
    steps.push({ cmd: ["cargo", "fmt", "--check"], cwd: targets.cargoDir });
    if (targets.isTauriProject) {
      steps.push({
        cmd: ["cargo", "clippy", "--", "-D", "warnings"],
        cwd: targets.cargoDir,
      });
      steps.push({ cmd: ["cargo", "test", "--lib"], cwd: targets.cargoDir });
    } else {
      steps.push({
        cmd: ["cargo", "clippy", "--all-targets", "--", "-D", "warnings"],
        cwd: targets.cargoDir,
      });
      steps.push({ cmd: ["cargo", "test"], cwd: targets.cargoDir });
    }
  }

  if (config?.preflightAfter) {
    for (const cmd of config.preflightAfter) {
      steps.push({ cmd, cwd });
    }
  }

  return steps;
}

function runPreflightChecks(
  cwd: string,
  targets: DetectedVersionTargets,
  config?: ReleaseConfig,
): void {
  const steps = buildPreflightSteps(cwd, targets, config);
  const total = steps.length;
  for (let i = 0; i < total; i++) {
    const step = steps[i];
    if (!step) continue;
    const relCwd = path.relative(cwd, step.cwd) || ".";
    console.log(
      `[release] ${i + 1}/${total} 事前検証 (${relCwd}): ${step.cmd.join(" ")}...`,
    );
    runCmd(step.cmd, { cwd: step.cwd });
  }
}

/** バージョン更新後の整形・検証ステップ定義 */
export interface PostBumpStep {
  cmd: string[];
  cwd: string;
  description: string;
}

/** バージョン更新・CHANGELOG 生成後に実行するフォーマット・検証コマンド一覧を構築する */
export function buildPostBumpSteps(
  cwd: string,
  targets: DetectedVersionTargets,
  stagedFiles: readonly string[],
  skipCheck: boolean,
): PostBumpStep[] {
  if (!targets.packageJsonPath) return [];

  const steps: PostBumpStep[] = [];
  const fmtTargets = stagedFiles.filter((file) =>
    /\.(?:json|md|ts|tsx|js|jsx|mjs|cjs|yml|yaml|css|scss|html)$/i.test(file),
  );
  if (fmtTargets.length > 0) {
    steps.push({
      cmd: ["bun", "fmt", "--no-script", "--", ...fmtTargets],
      cwd,
      description: `更新ファイルのフォーマットを整形しています (${fmtTargets.join(", ")})...`,
    });
  }

  if (skipCheck) return steps;

  const pkg = JSON.parse(readFileSync(targets.packageJsonPath, "utf8")) as {
    scripts?: Record<string, string>;
  };
  const scripts = pkg.scripts ?? {};
  if (scripts["check"]) {
    steps.push({
      cmd: ["bun", "run", "check"],
      cwd,
      description: "更新後の最終検証: bun run check...",
    });
  }

  return steps;
}

function runPostBumpFormatAndCheck(
  cwd: string,
  targets: DetectedVersionTargets,
  stagedFiles: readonly string[],
  skipCheck: boolean,
): void {
  const steps = buildPostBumpSteps(cwd, targets, stagedFiles, skipCheck);
  for (const step of steps) {
    console.log(`[release] ${step.description}`);
    runCmd(step.cmd, { cwd: step.cwd });
  }
}

/** 出力ファイルパスが `cwd` 配下の安全な相対パス（`.git` 外・先頭 `-` 禁止・Symlink 禁止）であることを検証して解決する */
export function resolveSafeOutputPath(
  cwd: string,
  relPath: string,
): { absPath: string; relPath: string } {
  const absPath = resolveSafeRepoPath(cwd, relPath, "出力ファイルパス");
  const rel = path.relative(path.resolve(cwd), absPath).replace(/\\/g, "/");
  return { absPath, relPath: rel };
}

function warnIfUpdaterPubkeyMissing(tauriConfPath: string | null): void {
  if (!tauriConfPath) return;
  const raw = readFileSync(tauriConfPath, "utf8");
  const conf = JSON.parse(raw) as {
    plugins?: { updater?: { pubkey?: string } };
  };
  if (conf.plugins?.updater && !(conf.plugins.updater.pubkey?.trim() ?? "")) {
    console.warn(
      "[release][警告] src-tauri/tauri.conf.json の plugins.updater.pubkey が未設定です。" +
        "署名付き自動更新を有効にする場合は事前に鍵ペアを生成し pubkey を設定してください。",
    );
  }
}

function executeReleaseTagCommand(params: {
  cwd: string;
  currentVersion: string;
  tauriConfPath: string | null;
  dryRun: boolean;
  noPush: boolean;
}): void {
  const tag = `v${params.currentVersion}`;
  ensureNoLocalTag(params.cwd, tag);
  ensureNoRemoteTag(params.cwd, tag);
  warnIfUpdaterPubkeyMissing(params.tauriConfPath);

  if (params.dryRun) {
    console.log(`[release][dry-run] タグ作成予定: ${tag}`);
    return;
  }

  createAnnotatedTag(params.cwd, tag);
  console.log(`[release] 注釈付きタグ ${tag} を作成しました。`);

  if (!params.noPush) {
    pushHeadAndTagAtomically(params.cwd, tag);
    console.log(
      `[release] ${tag} を origin へ原子的に push しました。GitHub Actions が開始されます。`,
    );
  } else {
    console.log("[release] --no-push 指定のため push をスキップしました。");
  }
}

function applyVersionBumpAndCommit(params: {
  cwd: string;
  targets: DetectedVersionTargets;
  nextVersion: string;
  nextTag: string;
  shouldSyncCargoLock: boolean;
  cargoLockPath: string | null;
  changelogPath: string | null;
  changelogRel: string | null;
  filesToStage: readonly string[];
  skipCheck: boolean;
}): void {
  const {
    cwd,
    targets,
    nextVersion,
    nextTag,
    shouldSyncCargoLock,
    cargoLockPath,
    changelogPath,
    changelogRel,
    filesToStage,
    skipCheck,
  } = params;
  const allowedStageSet = new Set(filesToStage.map(normalizePosixPath));
  const snapshots = captureFileSnapshots([
    targets.packageJsonPath,
    targets.tauriConfPath,
    targets.cargoTomlPath,
    shouldSyncCargoLock ? cargoLockPath : null,
    changelogPath,
  ]);

  let staged = false;
  try {
    if (targets.packageJsonPath) {
      const raw = readFileSync(targets.packageJsonPath, "utf8");
      writeFileSync(
        targets.packageJsonPath,
        replaceJsonTopLevelVersion(raw, nextVersion),
        "utf8",
      );
    }
    if (targets.tauriConfPath) {
      const raw = readFileSync(targets.tauriConfPath, "utf8");
      writeFileSync(
        targets.tauriConfPath,
        replaceJsonTopLevelVersion(raw, nextVersion),
        "utf8",
      );
    }
    if (targets.cargoTomlPath) {
      const raw = readFileSync(targets.cargoTomlPath, "utf8");
      writeFileSync(
        targets.cargoTomlPath,
        replaceCargoTomlVersion(raw, nextVersion),
        "utf8",
      );
    }
    if (shouldSyncCargoLock && targets.cargoDir && targets.crateName) {
      console.log(
        `[release] Cargo.lock (${targets.crateName}) を同期しています...`,
      );
      runCmd(["cargo", "update", "-p", targets.crateName], {
        cwd: targets.cargoDir,
      });
    }
    if (changelogRel) {
      console.log(`[release] ${changelogRel} を最新化しています...`);
      generateChangelogFile({
        cwd,
        outputFile: changelogRel,
        pendingReleaseTag: nextTag,
      });
    }

    runPostBumpFormatAndCheck(cwd, targets, filesToStage, skipCheck);

    const dirtyAfterPostBump = listDirtyWorkingTreePaths(cwd);
    const unexpectedDirty = dirtyAfterPostBump.filter(
      (filePath) => !allowedStageSet.has(filePath),
    );
    if (unexpectedDirty.length > 0) {
      throw new Error(
        `更新後の整形・検証でリリース対象外のファイルが変更されたため中断しました（対象ファイルはロールバックします、対象外ファイルは手動で確認してください）:\n${unexpectedDirty.join("\n")}`,
      );
    }

    runCmd(["git", "add", "--", ...filesToStage], { cwd });
    staged = true;
    runCmd(["git", "commit", "-m", `Dev: バージョンを ${nextTag} へ更新`], {
      cwd,
    });
  } catch (err) {
    if (staged) {
      unstageFilesQuietly(cwd, [...filesToStage]);
    }
    try {
      restoreFileSnapshots(snapshots);
      console.error(
        "[release] 処理中にエラーが発生したため、変更したファイルを元の状態へロールバックしました。",
      );
    } catch (rollbackErr) {
      console.error(
        `[release][警告] ロールバックに失敗しました: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
      );
    }
    throw err;
  }
}

function verifyBranchAndRunPreflight(params: {
  cwd: string;
  options: ReleaseOptions;
  targets: DetectedVersionTargets;
  config: ReleaseConfig | undefined;
  currentVersion: string;
  nextVersion: string;
}): string {
  const { cwd, options, targets, config, currentVersion, nextVersion } = params;
  if (!options.dryRun) {
    ensureCleanWorkingTree(cwd);
  }
  const branch = ensureAttachedBranch(cwd);
  assertAllowedReleaseBranch({
    branch,
    versions:
      currentVersion === nextVersion
        ? [currentVersion]
        : [currentVersion, nextVersion],
    allowedBranches: config?.allowedBranches,
  });

  if (options.command === "release") {
    assertConsistentVersions(targets);
  }

  if (parseSemver(nextVersion).preTag === null) {
    assertNoPrimeBranchDependencies(cwd);
  }

  if (options.dryRun) {
    console.log(
      "[release] --dry-run 指定のため事前チェックの実行をスキップしました。",
    );
  } else if (!options.skipCheck) {
    runPreflightChecks(cwd, targets, config);
    const dirtyAfterPreflight = listDirtyWorkingTreePaths(cwd);
    if (dirtyAfterPreflight.length > 0) {
      throw new Error(
        `事前検証後に未コミットの変更が残っているため中断しました。変更を確認・反映してから再実行してください:\n${dirtyAfterPreflight.join("\n")}`,
      );
    }
  } else {
    console.log(
      "[release] --skip-check により事前チェックをスキップしました。",
    );
  }

  return branch;
}

function resolveEffectivePreTag(
  explicitPreTag: string | undefined,
  currentPreTag: string | null,
  defaultPreTag: string | undefined,
): string | undefined {
  if (explicitPreTag !== undefined) {
    return assertValidPreTag(explicitPreTag);
  }
  return currentPreTag !== null ? undefined : defaultPreTag;
}

function resolveConfiguredChangelogRel(
  changelogFile: string | boolean | undefined,
): string | null {
  if (typeof changelogFile === "string") return changelogFile;
  return changelogFile === true ? "README/CHANGELOG.md" : null;
}

function resolveReleaseStagePlan(
  cwd: string,
  targets: DetectedVersionTargets,
  config: ReleaseConfig | undefined,
): {
  cargoLockPath: string | null;
  shouldSyncCargoLock: boolean;
  changelogAbsPath: string | null;
  changelogRel: string | null;
  filesToStage: string[];
} {
  const targetRelPaths = [
    targets.packageJsonPath,
    targets.tauriConfPath,
    targets.cargoTomlPath,
  ]
    .filter((p): p is string => p !== null)
    .map((p) => normalizePosixPath(path.relative(cwd, p)));

  const cargoLockPath = resolveCargoLockPath(cwd, targets.cargoDir);
  const cargoLockRel = cargoLockPath
    ? normalizePosixPath(path.relative(cwd, cargoLockPath))
    : null;
  const rawChangelogRel = resolveConfiguredChangelogRel(config?.changelogFile);
  const safeChangelog = rawChangelogRel
    ? resolveSafeOutputPath(cwd, rawChangelogRel)
    : null;
  const changelogRel = safeChangelog?.relPath ?? null;

  const shouldSyncCargoLock = Boolean(
    targets.cargoDir &&
    targets.crateName &&
    cargoLockPath &&
    cargoLockRel &&
    existsSync(cargoLockPath) &&
    isGitTracked(cwd, cargoLockRel),
  );

  const filesToStage = [...targetRelPaths];
  if (shouldSyncCargoLock && cargoLockRel) filesToStage.push(cargoLockRel);
  if (changelogRel) filesToStage.push(changelogRel);

  return {
    cargoLockPath,
    shouldSyncCargoLock,
    changelogAbsPath: safeChangelog?.absPath ?? null,
    changelogRel,
    filesToStage,
  };
}

/** SemVer バージョン更新またはリリース用タグ作成を実行する */
export function runRelease(options: ReleaseOptions): void {
  if (options.tag && options.command === "release") {
    throw new Error(
      "--tag は major / minor / patch / pre と組み合わせて指定してください（release は既定でタグを作成します）",
    );
  }

  const cwd = path.resolve(options.cwd);
  const config = loadToolkitDevConfig(cwd).release;
  const targets = detectVersionTargets(cwd, config);
  const currentVersion = readCurrentVersion(targets);
  const currentParsed = parseSemver(currentVersion);
  const preTag = resolveEffectivePreTag(
    options.preTag,
    currentParsed.preTag,
    config?.defaultPreTag,
  );
  const nextVersion = computeNextVersion(
    currentVersion,
    options.command,
    preTag,
    { startPrerelease: options.startPrerelease },
  );

  console.log(
    `[release] コマンド: ${options.command} / 現在バージョン: v${currentVersion} → 対象: v${nextVersion}`,
  );
  if (options.dryRun) {
    console.log(
      "[release] --dry-run モードのため変更・コミット・push は行いません。",
    );
  }

  const branch = verifyBranchAndRunPreflight({
    cwd,
    options,
    targets,
    config,
    currentVersion,
    nextVersion,
  });

  if (options.command === "release") {
    executeReleaseTagCommand({
      cwd,
      currentVersion,
      tauriConfPath: targets.tauriConfPath,
      dryRun: options.dryRun,
      noPush: options.noPush,
    });
    return;
  }

  const nextTag = `v${nextVersion}`;
  if (options.tag) {
    ensureNoLocalTag(cwd, nextTag);
    if (!options.noPush) {
      ensureNoRemoteTag(cwd, nextTag);
    }
    warnIfUpdaterPubkeyMissing(targets.tauriConfPath);
  }

  const stagePlan = resolveReleaseStagePlan(cwd, targets, config);

  if (options.dryRun) {
    console.log(
      `[release][dry-run] 更新予定ファイル: ${stagePlan.filesToStage.join(", ")} (${currentVersion} -> ${nextVersion})`,
    );
    if (options.tag) {
      console.log(`[release][dry-run] タグ作成予定: ${nextTag}`);
    }
    return;
  }

  applyVersionBumpAndCommit({
    cwd,
    targets,
    nextVersion,
    nextTag,
    shouldSyncCargoLock: stagePlan.shouldSyncCargoLock,
    cargoLockPath: stagePlan.cargoLockPath,
    changelogPath: stagePlan.changelogAbsPath,
    changelogRel: stagePlan.changelogRel,
    filesToStage: stagePlan.filesToStage,
    skipCheck: options.skipCheck,
  });
  console.log(`[release] バージョン更新コミット ${nextTag} を作成しました。`);

  if (options.tag) {
    createAnnotatedTag(cwd, nextTag);
    console.log(`[release] 注釈付きタグ ${nextTag} を作成しました。`);
  }
  if (!options.noPush) {
    if (options.tag) {
      pushHeadAndTagAtomically(cwd, nextTag);
    } else {
      pushHead(cwd);
    }
  }

  for (const message of formatBumpCompletionMessages({
    nextVersion,
    branch,
    tagged: Boolean(options.tag),
    noPush: options.noPush,
  })) {
    console.log(`[release] ${message}`);
  }
}

/** CLI 引数をパースして `runRelease` を実行する */
export function runReleaseCli(argv: string[]): void {
  if (hasHelpFlag(argv)) {
    console.log(
      [
        "使い方: ank-release <major|minor|patch|pre|release> [オプション]",
        "",
        "オプション:",
        "  --pre            major / minor / patch の繰り上げ先をプレリリースとして開始（例: 0.1.1-pre.3 → major --pre → 1.0.0-pre.1）",
        "  --pre-tag <TAG>  プレリリース識別子（既定: pre。alpha / beta / rc / canary 等も指定可）",
        "  --tag            バンプ後に注釈付きタグを作成し、push 時はコミットと原子的に送信（release とは併用不可）",
        "  --cwd <DIR>      対象リポジトリディレクトリ（既定: カレントディレクトリ）",
        "  --dry-run        ファイル更新・コミット・タグ作成・push を行わず確認のみ実行",
        "  --skip-check     事前検証ゲートをスキップ",
        "  --no-push        origin への push をスキップ",
      ].join("\n"),
    );
    return;
  }

  const parsed = parseCliArgs(argv, {
    booleanFlags: [
      "--pre",
      "--tag",
      "--dry-run",
      "--skip-check",
      "--no-push",
      "--help",
      "-h",
    ],
    valueFlags: ["--pre-tag", "--cwd"],
  });

  if (parsed.positionals.length !== 1) {
    throw new Error(
      "使い方: ank-release <major|minor|patch|pre|release> [--pre] [--pre-tag <tag>] [--tag] [--dry-run] [--skip-check] [--no-push] [--cwd <dir>]",
    );
  }

  const command = parsed.positionals[0] as BumpCommand | undefined;
  if (!command || !VALID_COMMANDS.includes(command)) {
    throw new Error(
      `未対応のコマンドです: ${String(command)}（major / minor / patch / pre / release を指定してください）`,
    );
  }

  const preTagRaw = parsed.values.get("--pre-tag");
  const preTag =
    preTagRaw !== undefined ? assertValidPreTag(preTagRaw) : undefined;
  const cwd = parsed.values.get("--cwd") ?? process.cwd();

  runRelease({
    command,
    cwd,
    preTag,
    startPrerelease: parsed.flags.has("--pre"),
    tag: parsed.flags.has("--tag"),
    dryRun: parsed.flags.has("--dry-run"),
    skipCheck: parsed.flags.has("--skip-check"),
    noPush: parsed.flags.has("--no-push"),
  });
}

if (import.meta.main) {
  try {
    runReleaseCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[release][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
