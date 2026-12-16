#!/usr/bin/env bun
/**
 * ANKRED 共通 SemVer リリース自動化ツール (`ank-release`)
 *
 * 使い方:
 *   ank-release <major|minor|patch|pre|release> [--pre] [--pre-tag <tag>] [--dry-run] [--skip-check] [--no-push] [--cwd <dir>]
 *
 * 機能:
 *   1. 未コミット変更の巻き込みを防ぐクリーンツリー検査
 *   2. プロジェクト構成（Bun / Tauri / Pure Rust）に応じた事前検証ゲート自動実行
 *   3. package.json / src-tauri/tauri.conf.json / src-tauri/Cargo.toml / Cargo.toml / Cargo.lock の一括同期
 *   4. 既存タグ重複チェック・Tauri Updater pubkey 未設定警告・注釈付きタグ作成＆push
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateChangelogFile } from "./changelog.ts";
import { hasHelpFlag, parseCliArgs } from "./cliArgs.ts";
import { loadToolkitDevConfig, type ReleaseConfig } from "./config.ts";
import {
  captureFileSnapshots,
  type FileSnapshot,
  restoreFileSnapshots,
} from "./fileSnapshot.ts";
import {
  assertValidPreTag,
  type BumpCommand,
  computeNextVersion,
  type ParsedVersion,
  parseSemver,
  resolveSafeRepoPath,
} from "./semver.ts";
import {
  assertConsistentVersions,
  type DetectedVersionTargets,
  detectVersionTargets,
  readCargoPackageField,
  readCurrentVersion,
  replaceCargoTomlVersion,
  replaceJsonTopLevelVersion,
  resolveCargoLockPath,
} from "./versionFiles.ts";

export {
  assertConsistentVersions,
  captureFileSnapshots,
  computeNextVersion,
  detectVersionTargets,
  parseSemver,
  readCargoPackageField,
  replaceCargoTomlVersion,
  replaceJsonTopLevelVersion,
  resolveCargoLockPath,
  restoreFileSnapshots,
  type BumpCommand,
  type DetectedVersionTargets,
  type FileSnapshot,
  type ParsedVersion,
};

/** リリース実行オプション */
export interface ReleaseOptions {
  command: BumpCommand;
  cwd: string;
  preTag?: string;
  /** major / minor / patch の繰り上げ先をプレリリース（`-<tag>.1`）として開始する */
  startPrerelease?: boolean;
  dryRun: boolean;
  skipCheck: boolean;
  noPush: boolean;
}

const VALID_COMMANDS: readonly BumpCommand[] = [
  "major",
  "minor",
  "patch",
  "pre",
  "release",
];

function runCmd(
  cmd: string[],
  options: { cwd: string; capture?: boolean },
): string {
  const proc = Bun.spawnSync(cmd, {
    cwd: options.cwd,
    stdout: options.capture ? "pipe" : "inherit",
    stderr: options.capture ? "pipe" : "inherit",
  });
  if (proc.exitCode !== 0) {
    const stderr = options.capture
      ? new TextDecoder().decode(proc.stderr).trim()
      : "";
    throw new Error(
      `コマンド実行に失敗しました (${cmd.join(" ")})${stderr ? `: ${stderr}` : ""}`,
    );
  }
  return options.capture ? new TextDecoder().decode(proc.stdout).trim() : "";
}

function ensureAttachedBranch(cwd: string): string {
  const proc = Bun.spawnSync(["git", "symbolic-ref", "--short", "-q", "HEAD"], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const branch = new TextDecoder().decode(proc.stdout).trim();
  if (proc.exitCode !== 0 || !branch) {
    throw new Error(
      "detached HEAD 状態ではリリースを実行できません。ブランチをチェックアウトしてから実行してください。",
    );
  }
  return branch;
}

function ensureNoRemoteTag(cwd: string, tag: string): void {
  const hasOrigin = Bun.spawnSync(["git", "remote", "get-url", "origin"], {
    cwd,
    stdout: "ignore",
    stderr: "ignore",
  });
  if (hasOrigin.exitCode !== 0) return;

  const proc = Bun.spawnSync(
    ["git", "ls-remote", "--tags", "origin", `refs/tags/${tag}`],
    {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    console.warn(
      `[release][警告] リモート origin のタグ重複確認をスキップしました: ${stderr || `exitCode=${proc.exitCode}`}`,
    );
    return;
  }
  const stdout = new TextDecoder().decode(proc.stdout).trim();
  if (stdout.length > 0) {
    throw new Error(
      `リモート origin にタグ ${tag} は既に存在します。先にバージョンを上げてからリリースしてください。`,
    );
  }
}

function ensureCleanWorkingTree(cwd: string): void {
  const status = runCmd(["git", "status", "--porcelain"], {
    cwd,
    capture: true,
  });
  if (status.length > 0) {
    throw new Error(
      "未コミットの変更が残っています。先に変更をコミットまたは退避してから実行してください。\n" +
        status,
    );
  }
}

/** 事前検証ステップ定義 */
export interface PreflightStep {
  cmd: string[];
  cwd: string;
}

/**
 * プロジェクト構成に応じた事前検証コマンド一覧を構築する
 */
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
    if (scripts["check:ci"]) {
      steps.push({ cmd: ["bun", "run", "check:ci"], cwd });
    } else if (scripts.check) {
      steps.push({ cmd: ["bun", "run", "check"], cwd });
    }
    if (scripts.test) {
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

function unstageFilesQuietly(cwd: string, relPaths: readonly string[]): void {
  if (relPaths.length === 0) return;
  const hasHead =
    Bun.spawnSync(["git", "rev-parse", "--verify", "HEAD"], {
      cwd,
      stdout: "ignore",
      stderr: "ignore",
    }).exitCode === 0;
  const cmd = hasHead
    ? ["git", "reset", "-q", "HEAD", "--", ...relPaths]
    : ["git", "rm", "--cached", "-q", "--ignore-unmatch", "--", ...relPaths];
  Bun.spawnSync(cmd, {
    cwd,
    stdout: "ignore",
    stderr: "ignore",
  });
}

/**
 * バージョン更新・CHANGELOG 生成後に実行するフォーマット・検証コマンド一覧を構築する
 */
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
      cmd: ["bun", "fmt", "--", ...fmtTargets],
      cwd,
      description: `更新ファイルのフォーマットを整形しています (${fmtTargets.join(", ")})...`,
    });
  }

  if (skipCheck) return steps;

  const pkg = JSON.parse(readFileSync(targets.packageJsonPath, "utf8")) as {
    scripts?: Record<string, string>;
  };
  const scripts = pkg.scripts ?? {};
  if (scripts["check:ci"]) {
    steps.push({
      cmd: ["bun", "run", "check:ci"],
      cwd,
      description: "更新後の最終検証: bun run check:ci...",
    });
  } else if (fmtTargets.length > 0) {
    steps.push({
      cmd: ["bun", "fmt", "--check", "--", ...fmtTargets],
      cwd,
      description: "更新後の最終検証: bun fmt --check...",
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

function isGitTracked(cwd: string, relPath: string): boolean {
  const proc = Bun.spawnSync(
    ["git", "ls-files", "--error-unmatch", "--", relPath],
    {
      cwd,
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  return proc.exitCode === 0;
}

/**
 * 出力ファイルパスが `cwd` 配下の安全な相対パス（`.git` 外・先頭 `-` 禁止・Symlink 禁止）であることを検証して解決する
 */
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

/**
 * SemVer バージョン更新またはリリース用タグ作成を実行する
 */
export function runRelease(options: ReleaseOptions): void {
  const cwd = path.resolve(options.cwd);
  const config = loadToolkitDevConfig(cwd).release;
  const targets = detectVersionTargets(cwd, config);
  const currentVersion = readCurrentVersion(targets);
  const currentParsed = parseSemver(currentVersion);
  // 現在が既にプレリリースかつ CLI で --pre-tag 未指定なら既存識別子を維持する
  const preTag =
    options.preTag !== undefined
      ? assertValidPreTag(options.preTag)
      : currentParsed.preTag !== null
        ? undefined
        : config?.defaultPreTag;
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

  if (!options.dryRun) {
    ensureCleanWorkingTree(cwd);
    ensureAttachedBranch(cwd);
  }

  if (options.command === "release") {
    if (options.dryRun) {
      ensureAttachedBranch(cwd);
    }
    assertConsistentVersions(targets);
  }

  if (options.dryRun) {
    console.log(
      "[release] --dry-run 指定のため事前チェックの実行をスキップしました。",
    );
  } else if (!options.skipCheck) {
    runPreflightChecks(cwd, targets, config);
  } else {
    console.log(
      "[release] --skip-check により事前チェックをスキップしました。",
    );
  }

  if (options.command === "release") {
    const tag = `v${currentVersion}`;
    const existingTag = runCmd(["git", "tag", "-l", tag], {
      cwd,
      capture: true,
    });
    if (existingTag === tag) {
      throw new Error(
        `タグ ${tag} は既に存在します。先にバージョンを上げてからリリースしてください。`,
      );
    }

    ensureNoRemoteTag(cwd, tag);
    warnIfUpdaterPubkeyMissing(targets.tauriConfPath);

    if (options.dryRun) {
      console.log(`[release][dry-run] タグ作成予定: ${tag}`);
      return;
    }

    runCmd(["git", "tag", "-a", tag, "-m", `Release ${tag}`], { cwd });
    console.log(`[release] 注釈付きタグ ${tag} を作成しました。`);

    if (!options.noPush) {
      runCmd(["git", "push", "origin", "HEAD"], { cwd });
      runCmd(["git", "push", "origin", tag], { cwd });
      console.log(
        `[release] ${tag} を origin へ push しました。GitHub Actions が開始されます。`,
      );
    } else {
      console.log("[release] --no-push 指定のため push をスキップしました。");
    }
    return;
  }

  const targetRelPaths: string[] = [];
  if (targets.packageJsonPath) {
    targetRelPaths.push(
      path.relative(cwd, targets.packageJsonPath).replace(/\\/g, "/"),
    );
  }
  if (targets.tauriConfPath) {
    targetRelPaths.push(
      path.relative(cwd, targets.tauriConfPath).replace(/\\/g, "/"),
    );
  }
  if (targets.cargoTomlPath) {
    targetRelPaths.push(
      path.relative(cwd, targets.cargoTomlPath).replace(/\\/g, "/"),
    );
  }

  const cargoLockPath = resolveCargoLockPath(cwd, targets.cargoDir);
  const cargoLockRel = cargoLockPath
    ? path.relative(cwd, cargoLockPath).replace(/\\/g, "/")
    : null;

  const rawChangelogRel =
    typeof config?.changelogFile === "string"
      ? config.changelogFile
      : config?.changelogFile === true
        ? "README/CHANGELOG.md"
        : null;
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
  const changelogPath = safeChangelog?.absPath ?? null;

  const filesToStage = [...targetRelPaths];
  if (shouldSyncCargoLock && cargoLockRel) {
    filesToStage.push(cargoLockRel);
  }
  if (changelogRel) {
    filesToStage.push(changelogRel);
  }

  if (options.dryRun) {
    console.log(
      `[release][dry-run] 更新予定ファイル: ${filesToStage.join(", ")} (${currentVersion} -> ${nextVersion})`,
    );
    return;
  }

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
        pendingReleaseTag: `v${nextVersion}`,
      });
    }

    runPostBumpFormatAndCheck(cwd, targets, filesToStage, options.skipCheck);

    runCmd(["git", "add", "--", ...filesToStage], { cwd });
    staged = true;
    runCmd(
      ["git", "commit", "-m", `Dev: バージョンを v${nextVersion} へ更新`],
      {
        cwd,
      },
    );
  } catch (err) {
    if (staged) {
      unstageFilesQuietly(cwd, filesToStage);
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
  console.log(
    `[release] バージョン更新コミット v${nextVersion} を作成しました。`,
  );

  if (!options.noPush) {
    runCmd(["git", "push", "origin", "HEAD"], { cwd });
    console.log("[release] 変更を origin へ push しました。");
  } else {
    console.log(
      "[release] --no-push 指定のため push をスキップしました。PR を prime へマージすると、プレリリース版は GitHub Actions により自動でタグ作成・GitHub Release 公開されます。",
    );
  }

  console.log(
    "[release] 完了！手動でタグ作成・公開する場合は `bun run release release`（または `ank-release release`）を実行してください。",
  );
}

/**
 * CLI 引数をパースして `runRelease` を実行する
 */
export function runReleaseCli(argv: string[]): void {
  if (hasHelpFlag(argv)) {
    console.log(
      [
        "使い方: ank-release <major|minor|patch|pre|release> [オプション]",
        "",
        "オプション:",
        "  --pre            major / minor / patch の繰り上げ先をプレリリースとして開始（例: 0.1.1-pre.3 → major --pre → 1.0.0-pre.1）",
        "  --pre-tag <TAG>  プレリリース識別子（既定: pre。alpha / beta / rc / canary 等も指定可）",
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
      "使い方: ank-release <major|minor|patch|pre|release> [--pre] [--pre-tag <tag>] [--dry-run] [--skip-check] [--no-push] [--cwd <dir>]",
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
