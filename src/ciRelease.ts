#!/usr/bin/env bun
/**
 * ANKRED 共通 CI リリース・外部レジストリ公開エンジン (`ank-ci-release` / `ank-dev ci-release`)
 * 使い方: ank-dev ci-release [--npm] [--crates] [--publish-crates-only] [--draft]
 * [--finalize --release-id <id>] [--tag <tag>] [--title-prefix <prefix>]
 * [--require-private] [--fix-updater-json] [--deploy-target
 * <auto|preview|production>] [--prerelease <auto|true|false>] [--dry-run]
 * [--cwd <dir>] [--output <path>] ank-dev assert-stable [version] [--cwd
 * <dir>]
 */

import path from "node:path";
import {
  assertPrivateRepository,
  assertValidReleaseId,
  createOrEditRelease,
  createOrUpdateDraftRelease,
  finalizeDraftRelease,
  formatReleaseTitle,
  writeGithubOutputs,
} from "./ciReleaseGithub.ts";
import {
  assertStableVersion,
  executePublishCratesOnly,
  isCratesVersionPublished as queryCratesVersionPublished,
  isNpmVersionPublished as queryNpmVersionPublished,
  REGISTRY_PUBLISHERS,
} from "./ciReleaseRegistry.ts";
import { parseCliArgs } from "./cliArgs.ts";
import { loadToolkitDevConfig } from "./config.ts";
import type {
  CommandResult,
  CommandRunner,
  RegistryFetcher,
} from "./processRunner.ts";
import {
  defaultFetchRegistry,
  defaultRunCommand,
  runCheckedCommand,
} from "./processRunner.ts";
import {
  assertAllowedReleaseBranch,
  DEFAULT_ALLOWED_RELEASE_BRANCHES,
} from "./releaseGit.ts";
import { generateReleaseNotesFromGit } from "./releaseNotes.ts";
import { assertSafeGitRef, parseSemver } from "./semver.ts";
import type { DetectedVersionTargets } from "./versionFiles.ts";
import {
  assertConsistentVersions,
  assertNoPrimeBranchDependencies,
  detectVersionTargets,
} from "./versionFiles.ts";

export { assertNoPrimeBranchDependencies, assertStableVersion };
export type { CommandResult, CommandRunner, RegistryFetcher };

/** プレリリース判定モード */
export type PrereleaseMode = "auto" | "true" | "false";

/** デプロイ先指定モード */
export type DeployTargetMode = "auto" | "preview" | "production";

/** 解決済みデプロイ先 */
export type ResolvedDeployTarget = "none" | "preview" | "production";

/** `runCiRelease` オプション */
export interface CiReleaseOptions {
  /** 対象リポジトリのルートディレクトリ（既定: カレント） */
  cwd?: string;
  /** 安定版かつ非 private 時に npm 公開を実行するか */
  npm?: boolean;
  /** 安定版時に crates.io 公開判定／実行を行うか */
  crates?: boolean;
  /** OIDC トークン発行後の crates.io 専用公開ステップとして実行するか */
  publishCratesOnly?: boolean;
  /** Draft Release を先行作成・更新するか */
  draft?: boolean;
  /** Draft Release をアトミック公開するか */
  finalize?: boolean;
  /** `--finalize` 対象の GitHub Release ID */
  releaseId?: string;
  /** `--finalize` 時の対象タグ名 */
  tag?: string;
  /** GitHub Release タイトル接頭辞 */
  titlePrefix?: string;
  /** リポジトリが Private であることを Fail-Closed 検証するか */
  requirePrivate?: boolean;
  /** `--finalize` 時に `latest.json` のダウンロード URL を書き換えるか */
  fixUpdaterJson?: boolean;
  /** デプロイ先判定モード */
  deployTarget?: DeployTargetMode;
  /** プレリリース判定モード */
  prerelease?: PrereleaseMode;
  /** 外部コマンドを実行せず計画ログのみ出力するか */
  dryRun?: boolean;
  /** GitHub Actions の `GITHUB_OUTPUT` 出力先パス */
  outputPath?: string;
  /** 環境変数マップ（テスト DI 用） */
  env?: Record<string, string | undefined>;
  /** 外部コマンド実行関数（テスト DI 用） */
  runCommand?: CommandRunner;
  /** 外部レジストリ照会関数（テスト DI 用） */
  fetchRegistry?: RegistryFetcher;
  /** リリースノート生成関数（テスト DI 用） */
  generateNotes?: (opts: { cwd: string; tag: string }) => string;
}

/** `runCiRelease` 実行結果 */
export interface CiReleaseResult {
  /** 既存タグ等の理由によりリリース処理をスキップしたか */
  skipped: boolean;
  /** スキップ理由 */
  reason?: string;
  /** 対象タグ名 */
  tagName: string | null;
  /** 対象バージョン文字列 */
  version: string | null;
  /** プレリリース扱いとなったか */
  isPrerelease: boolean;
  /** LTS ブランチ（`lts/v<MAJOR>`）からのリリースか */
  isLts: boolean;
  /** 新規 Git タグを作成・push したか */
  tagCreated: boolean;
  /** GitHub Release を作成・更新・公開したか */
  releaseUpdated: boolean;
  /** 対象または作成された GitHub Release ID */
  releaseId: string | null;
  /** 解決されたデプロイ先 */
  deployTarget: ResolvedDeployTarget;
  /** Npm への公開を実行したか */
  npmPublished: boolean;
  /** Crates.io への公開を実行したか */
  cratesPublished: boolean;
  /** 後続ステップ（OIDC）での crates.io 公開が必要か */
  shouldPublishCrates: boolean;
}

/** Npm レジストリに指定パッケージの指定バージョンが公開済みかを照会する */
export async function isNpmVersionPublished(
  packageName: string,
  version: string,
  fetchRegistry: RegistryFetcher = defaultFetchRegistry,
): Promise<boolean> {
  return queryNpmVersionPublished(packageName, version, fetchRegistry);
}

/** Crates.io レジストリに指定クレートの指定バージョンが公開済みかを照会する */
export async function isCratesVersionPublished(
  crateName: string,
  version: string,
  fetchRegistry: RegistryFetcher = defaultFetchRegistry,
): Promise<boolean> {
  return queryCratesVersionPublished(crateName, version, fetchRegistry);
}

function normalizePrereleaseMode(raw: string | undefined): PrereleaseMode {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed === "auto") return "auto";
  if (trimmed === "true" || trimmed === "false") return trimmed;
  throw new Error(
    `--prerelease は auto / true / false のいずれかを指定してください: ${raw}`,
  );
}

function normalizeDeployTargetMode(raw: string | undefined): DeployTargetMode {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed === "auto") return "auto";
  if (trimmed === "preview" || trimmed === "production") return trimmed;
  throw new Error(
    `--deploy-target は auto / preview / production のいずれかを指定してください: ${raw}`,
  );
}

function resolvePrereleaseFlag(
  tagName: string,
  version: string,
  prereleaseMode: PrereleaseMode,
): boolean {
  const semverIsPre = parseSemver(version).preTag !== null;
  if (semverIsPre) {
    if (prereleaseMode === "false") {
      console.warn(
        `[ci-release] 警告: ${tagName} はプレリリース版のため --prerelease=false を無視し、強制的にプレリリースとして扱います。`,
      );
    }
    return true;
  }
  return prereleaseMode === "true";
}

type ResolvedCiRefContext =
  | {
      kind: "branch";
      branch: string;
      isLts: boolean;
      ltsMajor: number | null;
    }
  | {
      kind: "tag";
      tagName: string;
      isLts: false;
      ltsMajor: null;
    };

function resolveCiRefContext(params: {
  githubRef: string;
  versions: readonly string[];
  allowedBranches: readonly string[] | undefined;
}): ResolvedCiRefContext {
  const githubRef = params.githubRef.trim();
  const allowed =
    params.allowedBranches && params.allowedBranches.length > 0
      ? params.allowedBranches
      : DEFAULT_ALLOWED_RELEASE_BRANCHES;

  if (githubRef.startsWith("refs/heads/")) {
    const branch = githubRef.slice("refs/heads/".length);
    const info = assertAllowedReleaseBranch({
      branch,
      versions: params.versions,
      allowedBranches: allowed,
    });
    return {
      kind: "branch",
      branch: info.branch,
      isLts: info.isLts,
      ltsMajor: info.ltsMajor,
    };
  }

  if (githubRef.startsWith("refs/tags/")) {
    const tagName = assertSafeGitRef(
      githubRef.slice("refs/tags/".length),
      "タグ名",
    );
    return { kind: "tag", tagName, isLts: false, ltsMajor: null };
  }

  if (!githubRef) {
    throw new Error(
      `GITHUB_REF が未設定のためリリース元ブランチを検証できません。許可ブランチ（${allowed.join(", ")}）または v* タグから実行してください。`,
    );
  }
  throw new Error(
    `リリース処理を実行できない Git 参照です: ${githubRef}（許可ブランチ: ${allowed.join(", ")} または refs/tags/v*）`,
  );
}

function resolveDeployTarget(params: {
  eventName: string;
  isBranchRef: boolean;
  isLts: boolean;
  skipped: boolean;
  isPrerelease: boolean;
  version: string;
  mode: DeployTargetMode;
}): ResolvedDeployTarget {
  if (params.isLts) {
    if (params.mode === "production") {
      throw new Error(
        "LTS ブランチからは本番環境 (production) へ配備できません。",
      );
    }
    return params.mode === "preview" ? "preview" : "none";
  }
  if (params.mode === "preview") return "preview";
  if (params.mode === "production") {
    assertStableVersion(params.version);
    return "production";
  }
  if (params.eventName === "push" && params.isBranchRef) {
    return !params.skipped && !params.isPrerelease ? "production" : "preview";
  }
  if (params.eventName === "push") {
    return !params.isPrerelease ? "production" : "none";
  }
  return !params.isPrerelease ? "production" : "preview";
}

function tagExists(
  runner: CommandRunner,
  cwd: string,
  env: Record<string, string | undefined>,
  tagName: string,
): boolean {
  return (
    runner(["git", "rev-parse", "-q", "--verify", `refs/tags/${tagName}`], {
      cwd,
      env,
    }).exitCode === 0
  );
}

function resolveCommitHash(
  runner: CommandRunner,
  cwd: string,
  env: Record<string, string | undefined>,
  rev: string,
): string | null {
  const res = runner(["git", "rev-parse", "-q", "--verify", rev], { cwd, env });
  if (res.exitCode !== 0) return null;
  const hash = res.stdout.trim();
  return hash.length > 0 ? hash : null;
}

function executeFinalizeStep(params: {
  options: CiReleaseOptions;
  cwd: string;
  env: Record<string, string | undefined>;
  runner: CommandRunner;
  manifestVersion: string;
  eventName: string;
  githubRef: string;
  allowedBranches: readonly string[] | undefined;
  prereleaseMode: PrereleaseMode;
  deployTargetMode: DeployTargetMode;
  outputPath: string | undefined;
  dryRun: boolean;
}): CiReleaseResult {
  const releaseId = assertValidReleaseId(params.options.releaseId);
  const rawTag =
    (params.options.tag ?? "").trim() ||
    (params.githubRef.startsWith("refs/tags/")
      ? params.githubRef.slice("refs/tags/".length)
      : `v${params.manifestVersion}`);
  const tagName = assertSafeGitRef(rawTag, "タグ名");
  const version = tagName.replace(/^v/, "");
  parseSemver(version);
  const refCtx = resolveCiRefContext({
    githubRef: params.githubRef,
    versions: [version],
    allowedBranches: params.allowedBranches,
  });
  const isPrerelease = resolvePrereleaseFlag(
    tagName,
    version,
    params.prereleaseMode,
  );
  const releaseUpdated = finalizeDraftRelease({
    runner: params.runner,
    cwd: params.cwd,
    env: params.env,
    releaseId,
    tagName,
    isPrerelease,
    isLts: refCtx.isLts,
    fixUpdaterJson: params.options.fixUpdaterJson === true,
    dryRun: params.dryRun,
  });
  const deployTarget = resolveDeployTarget({
    eventName: params.eventName,
    isBranchRef: refCtx.kind === "branch",
    isLts: refCtx.isLts,
    skipped: false,
    isPrerelease,
    version,
    mode: params.deployTargetMode,
  });
  writeGithubOutputs(params.outputPath, {
    skipped: false,
    tag_name: tagName,
    version,
    is_prerelease: isPrerelease,
    is_lts: refCtx.isLts,
    tag_created: false,
    release_id: releaseId,
    deploy_target: deployTarget,
    should_publish_crates: false,
  });
  return {
    skipped: false,
    tagName,
    version,
    isPrerelease,
    isLts: refCtx.isLts,
    tagCreated: false,
    releaseUpdated,
    releaseId,
    deployTarget,
    npmPublished: false,
    cratesPublished: false,
    shouldPublishCrates: false,
  };
}

function resolveReleaseTagTarget(params: {
  runner: CommandRunner;
  cwd: string;
  env: Record<string, string | undefined>;
  manifestVersion: string;
  eventName: string;
  refCtx: ResolvedCiRefContext;
  refName: string;
  deployTargetMode: DeployTargetMode;
  outputPath: string | undefined;
}):
  | { kind: "skipped"; result: CiReleaseResult }
  | {
      kind: "proceed";
      tagName: string;
      version: string;
      shouldCreateTag: boolean;
    } {
  const {
    runner,
    cwd,
    env,
    manifestVersion,
    eventName,
    refCtx,
    refName,
    deployTargetMode,
    outputPath,
  } = params;

  if (eventName === "push" && refCtx.kind === "branch") {
    const version = manifestVersion;
    const tagName = assertSafeGitRef(`v${version}`, "タグ名");
    if (!tagExists(runner, cwd, env, tagName)) {
      return { kind: "proceed", tagName, version, shouldCreateTag: true };
    }
    const headCommit = resolveCommitHash(runner, cwd, env, "HEAD");
    const tagCommit = resolveCommitHash(
      runner,
      cwd,
      env,
      `refs/tags/${tagName}^{commit}`,
    );
    const isSameTargetCommit =
      headCommit !== null && tagCommit !== null && headCommit === tagCommit;
    if (!isSameTargetCommit) {
      const isPre = parseSemver(version).preTag !== null;
      const deployTarget = resolveDeployTarget({
        eventName,
        isBranchRef: true,
        isLts: refCtx.isLts,
        skipped: true,
        isPrerelease: isPre,
        version,
        mode: deployTargetMode,
      });
      console.log(
        `[ci-release] タグ ${tagName} は過去コミットで作成済みのためリリース処理をスキップします。`,
      );
      writeGithubOutputs(outputPath, {
        skipped: true,
        tag_name: tagName,
        version,
        is_prerelease: isPre,
        is_lts: refCtx.isLts,
        tag_created: false,
        release_id: "",
        deploy_target: deployTarget,
        should_publish_crates: false,
      });
      return {
        kind: "skipped",
        result: {
          skipped: true,
          reason: `タグ ${tagName} が既に存在`,
          tagName,
          version,
          isPrerelease: isPre,
          isLts: refCtx.isLts,
          tagCreated: false,
          releaseUpdated: false,
          releaseId: null,
          deployTarget,
          npmPublished: false,
          cratesPublished: false,
          shouldPublishCrates: false,
        },
      };
    }
    console.log(
      `[ci-release] タグ ${tagName} は現在の HEAD に作成済みのため、タグ作成をスキップして未完了の公開処理を続行します。`,
    );
    return { kind: "proceed", tagName, version, shouldCreateTag: false };
  }

  if (refCtx.kind === "tag") {
    const resolvedTag = refName || refCtx.tagName;
    const tagName = assertSafeGitRef(resolvedTag, "タグ名");
    const version = tagName.replace(/^v/, "");
    parseSemver(version);
    return { kind: "proceed", tagName, version, shouldCreateTag: false };
  }

  const version = manifestVersion;
  const tagName = assertSafeGitRef(`v${version}`, "タグ名");
  return {
    kind: "proceed",
    tagName,
    version,
    shouldCreateTag: !tagExists(runner, cwd, env, tagName),
  };
}

function createAndPushTagIfNeeded(params: {
  shouldCreateTag: boolean;
  dryRun: boolean;
  runner: CommandRunner;
  cwd: string;
  env: Record<string, string | undefined>;
  tagName: string;
}): boolean {
  if (!params.shouldCreateTag) return false;
  if (params.dryRun) {
    console.log(
      `[ci-release][dry-run] git tag -a ${params.tagName} -m "Release ${params.tagName}" && git push origin refs/tags/${params.tagName}`,
    );
    return false;
  }
  runCheckedCommand(
    params.runner,
    [
      "git",
      "-c",
      "user.name=github-actions[bot]",
      "-c",
      "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "tag",
      "-a",
      params.tagName,
      "-m",
      `Release ${params.tagName}`,
    ],
    { cwd: params.cwd, env: params.env },
    `Git タグ作成 (${params.tagName})`,
  );
  runCheckedCommand(
    params.runner,
    ["git", "push", "origin", `refs/tags/${params.tagName}`],
    { cwd: params.cwd, env: params.env },
    `Git タグ push (${params.tagName})`,
  );
  console.log(
    `[ci-release] 注釈付きタグ ${params.tagName} を作成・push しました。`,
  );
  return true;
}

async function publishStableRegistries(params: {
  isPrerelease: boolean;
  ltsMajor: number | null;
  tagName: string;
  options: CiReleaseOptions;
  cwd: string;
  env: Record<string, string | undefined>;
  targets: DetectedVersionTargets;
  version: string;
  dryRun: boolean;
  runner: CommandRunner;
  fetchRegistry: RegistryFetcher;
}): Promise<{
  npmPublished: boolean;
  cratesPublished: boolean;
  shouldPublishCrates: boolean;
}> {
  if (params.isPrerelease) {
    if (params.options.npm || params.options.crates) {
      console.log(
        `[ci-release] プレリリース版 (${params.tagName}) のため、外部レジストリ（npm / crates.io）への公開をスキップします。`,
      );
    }
    return {
      npmPublished: false,
      cratesPublished: false,
      shouldPublishCrates: false,
    };
  }

  assertNoPrimeBranchDependencies(params.cwd);

  let npmPublished = false;
  let cratesPublished = false;
  let shouldPublishCrates = false;
  const publishCtx = {
    cwd: params.cwd,
    env: params.env,
    targets: params.targets,
    version: params.version,
    ltsMajor: params.ltsMajor,
    dryRun: params.dryRun,
    runner: params.runner,
    fetchRegistry: params.fetchRegistry,
  };
  if (params.options.npm) {
    const npmOutcome = await REGISTRY_PUBLISHERS.npm.publish(publishCtx);
    npmPublished = npmOutcome.published;
  }
  if (params.options.crates) {
    const cratesOutcome = await REGISTRY_PUBLISHERS.crates.publish(publishCtx);
    cratesPublished = cratesOutcome.published;
    shouldPublishCrates = cratesOutcome.shouldPublishExternally;
  }
  return { npmPublished, cratesPublished, shouldPublishCrates };
}

function publishGithubRelease(params: {
  options: CiReleaseOptions;
  runner: CommandRunner;
  cwd: string;
  env: Record<string, string | undefined>;
  tagName: string;
  releaseTitle: string;
  isPrerelease: boolean;
  isLts: boolean;
  dryRun: boolean;
}): { releaseUpdated: boolean; releaseId: string | null } {
  const rawNotes = params.options.generateNotes
    ? params.options.generateNotes({ cwd: params.cwd, tag: params.tagName })
    : generateReleaseNotesFromGit({ cwd: params.cwd, tag: params.tagName });
  const notesBody =
    rawNotes.trim().length > 0
      ? `${rawNotes.trim()}\n`
      : `Release ${params.tagName}\n`;

  if (params.options.draft) {
    const draftRes = createOrUpdateDraftRelease({
      runner: params.runner,
      cwd: params.cwd,
      env: params.env,
      tagName: params.tagName,
      releaseTitle: params.releaseTitle,
      notesBody,
      isPrerelease: params.isPrerelease,
      isLts: params.isLts,
      dryRun: params.dryRun,
    });
    return { releaseUpdated: draftRes.updated, releaseId: draftRes.releaseId };
  }

  const releaseUpdated = createOrEditRelease({
    runner: params.runner,
    cwd: params.cwd,
    env: params.env,
    tagName: params.tagName,
    releaseTitle: params.releaseTitle,
    notesBody,
    isPrerelease: params.isPrerelease,
    isLts: params.isLts,
    dryRun: params.dryRun,
  });
  return { releaseUpdated, releaseId: null };
}

async function runPublishCratesOnlyStep(params: {
  cwd: string;
  env: Record<string, string | undefined>;
  targets: DetectedVersionTargets;
  manifestVersion: string;
  githubRef: string;
  allowedBranches: readonly string[] | undefined;
  dryRun: boolean;
  runner: CommandRunner;
  fetchRegistry: RegistryFetcher;
}): Promise<CiReleaseResult> {
  const refCtx = params.githubRef.trim()
    ? resolveCiRefContext({
        githubRef: params.githubRef,
        versions: [params.manifestVersion],
        allowedBranches: params.allowedBranches,
      })
    : null;
  const outcome = await executePublishCratesOnly({
    cwd: params.cwd,
    env: params.env,
    targets: params.targets,
    version: params.manifestVersion,
    dryRun: params.dryRun,
    runner: params.runner,
    fetchRegistry: params.fetchRegistry,
  });
  const stableVersion = assertStableVersion(params.manifestVersion);
  return {
    skipped: outcome.skipped,
    reason: outcome.reason,
    tagName: `v${stableVersion}`,
    version: stableVersion,
    isPrerelease: false,
    isLts: refCtx?.isLts ?? false,
    tagCreated: false,
    releaseUpdated: false,
    releaseId: null,
    deployTarget: "none",
    npmPublished: false,
    cratesPublished: outcome.published,
    shouldPublishCrates: false,
  };
}

async function executeStandardReleaseStep(params: {
  options: CiReleaseOptions;
  cwd: string;
  env: Record<string, string | undefined>;
  runner: CommandRunner;
  fetchRegistry: RegistryFetcher;
  targets: DetectedVersionTargets;
  manifestVersion: string;
  eventName: string;
  githubRef: string;
  refName: string;
  allowedBranches: readonly string[] | undefined;
  prereleaseMode: PrereleaseMode;
  deployTargetMode: DeployTargetMode;
  outputPath: string | undefined;
  dryRun: boolean;
}): Promise<CiReleaseResult> {
  const {
    options,
    cwd,
    env,
    runner,
    fetchRegistry,
    targets,
    manifestVersion,
    eventName,
    githubRef,
    refName,
    allowedBranches,
    prereleaseMode,
    deployTargetMode,
    outputPath,
    dryRun,
  } = params;

  const refCtx = resolveCiRefContext({
    githubRef,
    versions: [manifestVersion],
    allowedBranches,
  });

  const resolvedTarget = resolveReleaseTagTarget({
    runner,
    cwd,
    env,
    manifestVersion,
    eventName,
    refCtx,
    refName,
    deployTargetMode,
    outputPath,
  });
  if (resolvedTarget.kind === "skipped") {
    return resolvedTarget.result;
  }

  const { tagName, version, shouldCreateTag } = resolvedTarget;
  const isPrerelease = resolvePrereleaseFlag(tagName, version, prereleaseMode);
  const releaseTitle = formatReleaseTitle(tagName, options.titlePrefix);
  const tagCreated = createAndPushTagIfNeeded({
    shouldCreateTag,
    dryRun,
    runner,
    cwd,
    env,
    tagName,
  });

  const { releaseUpdated, releaseId } = publishGithubRelease({
    options,
    runner,
    cwd,
    env,
    tagName,
    releaseTitle,
    isPrerelease,
    isLts: refCtx.isLts,
    dryRun,
  });

  const regRes = await publishStableRegistries({
    isPrerelease,
    ltsMajor: refCtx.ltsMajor,
    tagName,
    options,
    cwd,
    env,
    targets,
    version,
    dryRun,
    runner,
    fetchRegistry,
  });

  const deployTarget = resolveDeployTarget({
    eventName,
    isBranchRef: refCtx.kind === "branch",
    isLts: refCtx.isLts,
    skipped: false,
    isPrerelease,
    version,
    mode: deployTargetMode,
  });

  writeGithubOutputs(outputPath, {
    skipped: false,
    tag_name: tagName,
    version,
    is_prerelease: isPrerelease,
    is_lts: refCtx.isLts,
    tag_created: tagCreated,
    release_id: releaseId ?? "",
    deploy_target: deployTarget,
    should_publish_crates: regRes.shouldPublishCrates,
  });

  return {
    skipped: false,
    tagName,
    version,
    isPrerelease,
    isLts: refCtx.isLts,
    tagCreated,
    releaseUpdated,
    releaseId,
    deployTarget,
    npmPublished: regRes.npmPublished,
    cratesPublished: regRes.cratesPublished,
    shouldPublishCrates: regRes.shouldPublishCrates,
  };
}

/** 統合 CI リリース処理（タグ作成・GitHub Release 更新・npm / crates.io 公開判定および実行） */
export async function runCiRelease(
  options: CiReleaseOptions = {},
): Promise<CiReleaseResult> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const runner = options.runCommand ?? defaultRunCommand;
  const fetchRegistry = options.fetchRegistry ?? defaultFetchRegistry;
  const dryRun = options.dryRun === true;
  const outputPath = options.outputPath ?? env["GITHUB_OUTPUT"];
  const prereleaseMode = normalizePrereleaseMode(options.prerelease);
  const deployTargetMode = normalizeDeployTargetMode(options.deployTarget);

  if (options.draft && options.finalize) {
    throw new Error("--draft と --finalize は同時に指定できません");
  }
  if (options.requirePrivate) {
    assertPrivateRepository({ runner, cwd, env });
  }

  const allowedBranches = loadToolkitDevConfig(cwd).release?.allowedBranches;
  const targets = detectVersionTargets(cwd);
  const manifestVersion = assertConsistentVersions(targets);
  parseSemver(manifestVersion);

  const eventName =
    env["GITHUB_EVENT_NAME"] ?? env["EVENT_NAME"] ?? "workflow_dispatch";
  const githubRef = env["GITHUB_REF"] ?? "";
  const refName = env["GITHUB_REF_NAME"] ?? env["REF_NAME"] ?? "";

  if (options.publishCratesOnly) {
    return runPublishCratesOnlyStep({
      cwd,
      env,
      targets,
      manifestVersion,
      githubRef,
      allowedBranches,
      dryRun,
      runner,
      fetchRegistry,
    });
  }

  if (options.finalize) {
    return executeFinalizeStep({
      options,
      cwd,
      env,
      runner,
      manifestVersion,
      eventName,
      githubRef,
      allowedBranches,
      prereleaseMode,
      deployTargetMode,
      outputPath,
      dryRun,
    });
  }

  return executeStandardReleaseStep({
    options,
    cwd,
    env,
    runner,
    fetchRegistry,
    targets,
    manifestVersion,
    eventName,
    githubRef,
    refName,
    allowedBranches,
    prereleaseMode,
    deployTargetMode,
    outputPath,
    dryRun,
  });
}

/** `ank-dev assert-stable` CLI エントリポイント */
export function runAssertStableCli(argv: string[]): void {
  const parsed = parseCliArgs(argv, {
    booleanFlags: ["--help", "-h"],
    valueFlags: ["--cwd"],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方:",
        "  ank-dev assert-stable [version] [--cwd <dir>]",
        "",
        "指定バージョン（省略時は package.json / Cargo.toml の現在値）が",
        "プレリリース識別子を含まない安定版（MAJOR.MINOR.PATCH）であることを検証します。",
      ].join("\n"),
    );
    return;
  }

  if (parsed.positionals.length > 1) {
    throw new Error(
      `予期しない位置引数です: ${parsed.positionals.slice(1).join(" ")}`,
    );
  }

  const cwd = path.resolve(parsed.values.get("--cwd") ?? process.cwd());
  const explicitVersion = parsed.positionals[0];
  const version =
    explicitVersion ?? assertConsistentVersions(detectVersionTargets(cwd));
  const stable = assertStableVersion(version);
  if (explicitVersion === undefined) {
    assertNoPrimeBranchDependencies(cwd);
  }
  console.log(`[assert-stable] 安定版バージョンを確認しました: ${stable}`);
}

/** `ank-dev ci-release` / `ank-ci-release` CLI エントリポイント */
export async function runCiReleaseCli(argv: string[]): Promise<void> {
  const parsed = parseCliArgs(argv, {
    booleanFlags: [
      "--npm",
      "--crates",
      "--publish-crates-only",
      "--draft",
      "--finalize",
      "--require-private",
      "--fix-updater-json",
      "--dry-run",
      "--help",
      "-h",
    ],
    valueFlags: [
      "--prerelease",
      "--deploy-target",
      "--release-id",
      "--tag",
      "--title-prefix",
      "--cwd",
      "--output",
    ],
  });

  if (parsed.flags.has("--help") || parsed.flags.has("-h")) {
    console.log(
      [
        "使い方:",
        "  ank-dev ci-release [--npm] [--crates] [--publish-crates-only] [--draft] [--finalize --release-id <id>] [--tag <tag>] [--title-prefix <prefix>] [--require-private] [--fix-updater-json] [--deploy-target <auto|preview|production>] [--prerelease <auto|true|false>] [--dry-run] [--cwd <dir>] [--output <path>]",
        "",
        "オプション:",
        "  --npm                     安定版かつ private!=true の場合に npm publish --access public を実行",
        "  --crates                  安定版の場合に crates.io 公開判定（または CARGO_REGISTRY_TOKEN 使用時の公開）を実行",
        "  --publish-crates-only     OIDC トークン発行後の cargo publish 専用ステップとして実行",
        "  --draft                   単一 Draft Release を作成/更新し release_id を GITHUB_OUTPUT へ出力",
        "  --finalize                --release-id で指定した Draft Release をアトミック公開",
        "  --release-id <id>         --finalize 対象の GitHub Release ID（数値）",
        "  --tag <tag>               --finalize 時の対象タグ名（省略時は GITHUB_REF / manifest から解決）",
        '  --title-prefix <prefix>   GitHub Release タイトルの接頭辞（例: "ImageDrip" → "ImageDrip v1.0.0"）',
        "  --require-private         リポジトリが Private であることを Fail-Closed 検証",
        "  --fix-updater-json        --finalize 時に latest.json のダウンロード URL を該当タグ配下へ書き換え",
        "  --deploy-target <mode>    auto（既定）/ preview / production（production は安定版のみ許可）",
        "  --prerelease <mode>       auto（既定）/ true / false（プレリリース版は false 指定でも強制 true）",
        "  --dry-run                 外部コマンドを実行せず計画ログのみ出力",
        "  --cwd <dir>               対象リポジトリディレクトリ（既定: カレント）",
        "  --output <path>           GitHub Actions の GITHUB_OUTPUT 出力先ファイル",
      ].join("\n"),
    );
    return;
  }

  if (parsed.positionals.length > 0) {
    throw new Error(`予期しない位置引数です: ${parsed.positionals.join(" ")}`);
  }

  await runCiRelease({
    cwd: parsed.values.get("--cwd"),
    npm: parsed.flags.has("--npm"),
    crates: parsed.flags.has("--crates"),
    publishCratesOnly: parsed.flags.has("--publish-crates-only"),
    draft: parsed.flags.has("--draft"),
    finalize: parsed.flags.has("--finalize"),
    releaseId: parsed.values.get("--release-id"),
    tag: parsed.values.get("--tag"),
    titlePrefix: parsed.values.get("--title-prefix"),
    requirePrivate: parsed.flags.has("--require-private"),
    fixUpdaterJson: parsed.flags.has("--fix-updater-json"),
    deployTarget: normalizeDeployTargetMode(
      parsed.values.get("--deploy-target"),
    ),
    prerelease: normalizePrereleaseMode(parsed.values.get("--prerelease")),
    dryRun: parsed.flags.has("--dry-run"),
    outputPath: parsed.values.get("--output"),
  });
}

if (import.meta.main) {
  try {
    await runCiReleaseCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[ci-release][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
