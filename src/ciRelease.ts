#!/usr/bin/env bun
/**
 * ANKRED 共通 CI リリース・外部レジストリ公開エンジン (`ank-ci-release` / `ank-dev ci-release`)
 *
 * 使い方:
 *   ank-dev ci-release [--npm] [--crates] [--publish-crates-only] [--draft] [--finalize --release-id <id>] [--tag <tag>] [--title-prefix <prefix>] [--require-private] [--fix-updater-json] [--deploy-target <auto|preview|production>] [--prerelease <auto|true|false>] [--dry-run] [--cwd <dir>] [--output <path>]
 *   ank-dev assert-stable [version] [--cwd <dir>]
 */

import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCliArgs } from "./cliArgs.ts";
import { generateReleaseNotesFromGit } from "./releaseNotes.ts";
import { assertSafeGitRef, parseSemver } from "./semver.ts";
import {
  assertConsistentVersions,
  detectVersionTargets,
} from "./versionFiles.ts";

/** プレリリース判定モード */
export type PrereleaseMode = "auto" | "true" | "false";

/** デプロイ先指定モード */
export type DeployTargetMode = "auto" | "preview" | "production";

/** 解決済みデプロイ先 */
export type ResolvedDeployTarget = "none" | "preview" | "production";

/** 外部コマンド実行結果 */
export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** 外部コマンド実行インターフェース（テスト DI 用） */
export type CommandRunner = (
  cmd: string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
) => CommandResult;

/** 外部レジストリ照会インターフェース（テスト DI 用） */
export type RegistryFetcher = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{ status: number; json(): Promise<unknown> }>;

/** `runCiRelease` オプション */
export interface CiReleaseOptions {
  cwd?: string;
  npm?: boolean;
  crates?: boolean;
  publishCratesOnly?: boolean;
  draft?: boolean;
  finalize?: boolean;
  releaseId?: string;
  tag?: string;
  titlePrefix?: string;
  requirePrivate?: boolean;
  fixUpdaterJson?: boolean;
  deployTarget?: DeployTargetMode;
  prerelease?: PrereleaseMode;
  dryRun?: boolean;
  outputPath?: string;
  env?: Record<string, string | undefined>;
  runCommand?: CommandRunner;
  fetchRegistry?: RegistryFetcher;
  generateNotes?: (opts: { cwd: string; tag: string }) => string;
}

/** `runCiRelease` 実行結果 */
export interface CiReleaseResult {
  skipped: boolean;
  reason?: string;
  tagName: string | null;
  version: string | null;
  isPrerelease: boolean;
  tagCreated: boolean;
  releaseUpdated: boolean;
  releaseId: string | null;
  deployTarget: ResolvedDeployTarget;
  npmPublished: boolean;
  cratesPublished: boolean;
  shouldPublishCrates: boolean;
}

const CRATES_USER_AGENT =
  "ankred-toolkit-dev-ci-release (+https://github.com/Ank-red/toolkit-dev)";

function defaultRunCommand(
  cmd: string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
): CommandResult {
  const proc = Bun.spawnSync(cmd, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

async function defaultFetchRegistry(
  url: string,
  init?: { headers?: Record<string, string> },
): Promise<{ status: number; json(): Promise<unknown> }> {
  const response = await fetch(url, {
    headers: init?.headers,
    signal: AbortSignal.timeout(15_000),
  });
  return {
    status: response.status,
    json: () => response.json(),
  };
}

function runCheckedCommand(
  runner: CommandRunner,
  cmd: string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
  label: string,
): CommandResult {
  const res = runner(cmd, options);
  if (res.exitCode !== 0) {
    const detail = (res.stderr || res.stdout).trim();
    throw new Error(
      `${label} が失敗しました (exit ${res.exitCode})${detail ? `: ${detail}` : ""}`,
    );
  }
  return res;
}

function writeOutputs(
  outputPath: string | undefined,
  entries: Record<string, string | boolean>,
): void {
  if (!outputPath) return;
  const lines = Object.entries(entries).map(
    ([key, value]) => `${key}=${String(value)}`,
  );
  appendFileSync(outputPath, `${lines.join("\n")}\n`, "utf8");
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

function assertValidReleaseId(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`不正な release_id です: ${raw ?? "(空)"}`);
  }
  return trimmed;
}

function resolveGithubRepository(
  env: Record<string, string | undefined>,
): string {
  const repo = (env.GITHUB_REPOSITORY ?? "").trim();
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
    throw new Error(
      `GITHUB_REPOSITORY が未設定または不正です: ${repo || "(空)"}`,
    );
  }
  return repo;
}

function assertPrivateRepository(
  runner: CommandRunner,
  cwd: string,
  env: Record<string, string | undefined>,
): void {
  const repo = resolveGithubRepository(env);
  const res = runCheckedCommand(
    runner,
    ["gh", "api", `/repos/${repo}`, "--jq", ".private"],
    { cwd, env },
    `Private リポジトリ検証 (${repo})`,
  );
  if (res.stdout.trim() !== "true") {
    throw new Error(
      `UNLICENSED リポジトリ (${repo}) が Private ではないためリリースを緊急中止します`,
    );
  }
  console.log(`[ci-release] Private リポジトリ検証 OK: ${repo}`);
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

function resolveDeployTarget(params: {
  eventName: string;
  githubRef: string;
  skipped: boolean;
  isPrerelease: boolean;
  version: string;
  mode: DeployTargetMode;
}): ResolvedDeployTarget {
  if (params.mode === "preview") {
    return "preview";
  }
  if (params.mode === "production") {
    assertStableVersion(params.version);
    return "production";
  }
  if (params.eventName === "push" && params.githubRef === "refs/heads/prime") {
    return !params.skipped && !params.isPrerelease ? "production" : "preview";
  }
  if (params.eventName === "push") {
    return !params.isPrerelease ? "production" : "none";
  }
  return !params.isPrerelease ? "production" : "preview";
}

function formatReleaseTitle(
  tagName: string,
  titlePrefix: string | undefined,
): string {
  const prefix = (titlePrefix ?? "").trim();
  return prefix.length > 0 ? `${prefix} ${tagName}` : tagName;
}

function fixUpdaterLatestJson(params: {
  runner: CommandRunner;
  cwd: string;
  env: Record<string, string | undefined>;
  repo: string;
  releaseId: string;
  tagName: string;
  dryRun: boolean;
}): void {
  if (params.dryRun) {
    console.log(
      `[ci-release][dry-run] latest.json URL 書き換え (release_id=${params.releaseId}, tag=${params.tagName})`,
    );
    return;
  }

  const listRes = runCheckedCommand(
    params.runner,
    [
      "gh",
      "api",
      `/repos/${params.repo}/releases/${params.releaseId}/assets?per_page=100`,
    ],
    { cwd: params.cwd, env: params.env },
    `Release アセット一覧取得 (release_id=${params.releaseId})`,
  );
  const assets = JSON.parse(listRes.stdout) as Array<{
    id?: unknown;
    name?: unknown;
  }>;
  const targetAsset = Array.isArray(assets)
    ? assets.find((a) => a && a.name === "latest.json")
    : undefined;
  if (!targetAsset || targetAsset.id == null) {
    throw new Error(
      `latest.json が下書きリリース (release_id=${params.releaseId}) に見つかりません`,
    );
  }
  const assetId = assertValidReleaseId(String(targetAsset.id));

  const downloadRes = runCheckedCommand(
    params.runner,
    [
      "gh",
      "api",
      "-H",
      "Accept: application/octet-stream",
      `/repos/${params.repo}/releases/assets/${assetId}`,
    ],
    { cwd: params.cwd, env: params.env },
    `latest.json ダウンロード (asset_id=${assetId})`,
  );

  const manifest = JSON.parse(downloadRes.stdout) as {
    platforms?: Record<string, { url?: unknown; [k: string]: unknown }>;
    [k: string]: unknown;
  };
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !manifest.platforms ||
    typeof manifest.platforms !== "object"
  ) {
    throw new Error("latest.json に platforms フィールドが見つかりません");
  }

  const fromSegment = "/releases/latest/download/";
  const toSegment = `/releases/download/${params.tagName}/`;
  for (const entry of Object.values(manifest.platforms)) {
    if (entry && typeof entry.url === "string") {
      entry.url = entry.url.replaceAll(fromSegment, toSegment);
    }
  }

  const fixedJson = `${JSON.stringify(manifest, null, 2)}\n`;
  if (fixedJson.includes(fromSegment)) {
    throw new Error("latest.json の URL を書き換えられませんでした");
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ank-ci-updater-"));
  const fixedPath = path.join(tmpDir, "latest.json");
  try {
    writeFileSync(fixedPath, fixedJson, "utf8");
    runCheckedCommand(
      params.runner,
      [
        "gh",
        "api",
        "-X",
        "DELETE",
        `/repos/${params.repo}/releases/assets/${assetId}`,
      ],
      { cwd: params.cwd, env: params.env },
      `旧 latest.json 削除 (asset_id=${assetId})`,
    );
    runCheckedCommand(
      params.runner,
      [
        "gh",
        "api",
        "-X",
        "POST",
        "-H",
        "Content-Type: application/json",
        `https://uploads.github.com/repos/${params.repo}/releases/${params.releaseId}/assets?name=latest.json`,
        "--input",
        fixedPath,
      ],
      { cwd: params.cwd, env: params.env },
      `latest.json 再アップロード (release_id=${params.releaseId})`,
    );
    console.log(
      `[ci-release] latest.json の参照先を ${params.tagName} へ書き換えました。`,
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * バージョン文字列が安定版（プレリリース識別子を含まない `MAJOR.MINOR.PATCH`）であることを検証する
 *
 * プレリリース版または不正な SemVer の場合は例外を送出する（多層防御の第 3・第 4 防衛線）。
 */
export function assertStableVersion(version: string): string {
  const normalized = version.trim().replace(/^v/, "");
  const parsed = parseSemver(normalized);
  if (parsed.preTag !== null) {
    throw new Error(
      `プレリリース版 (${version.trim()}) は正式版レジストリ（npm / crates.io）へ公開できません。安定版（MAJOR.MINOR.PATCH）へ昇格してから実行してください。`,
    );
  }
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

/**
 * npm レジストリに指定パッケージの指定バージョンが公開済みかを照会する
 */
export async function isNpmVersionPublished(
  packageName: string,
  version: string,
  fetchRegistry: RegistryFetcher = defaultFetchRegistry,
): Promise<boolean> {
  const encodedName = encodeURIComponent(packageName).replace(/^%40/, "@");
  const url = `https://registry.npmjs.org/${encodedName}`;
  const res = await fetchRegistry(url, {
    headers: { Accept: "application/vnd.npm.install-v1+json" },
  });
  if (res.status === 404) return false;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(
      `npm レジストリ照会に失敗しました (${packageName}: HTTP ${res.status})`,
    );
  }
  const data = (await res.json()) as {
    versions?: Record<string, unknown>;
  } | null;
  return Boolean(
    data &&
    typeof data === "object" &&
    data.versions &&
    Object.hasOwn(data.versions, version),
  );
}

/**
 * crates.io レジストリに指定クレートの指定バージョンが公開済みかを照会する
 */
export async function isCratesVersionPublished(
  crateName: string,
  version: string,
  fetchRegistry: RegistryFetcher = defaultFetchRegistry,
): Promise<boolean> {
  const url = `https://crates.io/api/v1/crates/${encodeURIComponent(crateName)}`;
  const res = await fetchRegistry(url, {
    headers: { "User-Agent": CRATES_USER_AGENT },
  });
  if (res.status === 404) return false;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(
      `crates.io レジストリ照会に失敗しました (${crateName}: HTTP ${res.status})`,
    );
  }
  const data = (await res.json()) as {
    versions?: Array<{ num?: unknown }>;
  } | null;
  if (!data || !Array.isArray(data.versions)) return false;
  return data.versions.some((entry) => entry?.num === version);
}

function readPackageJsonMeta(packageJsonPath: string): {
  name: string | null;
  isPrivate: boolean;
} {
  const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
    name?: unknown;
    private?: unknown;
  };
  return {
    name:
      typeof pkg.name === "string" && pkg.name.trim().length > 0
        ? pkg.name.trim()
        : null,
    isPrivate: pkg.private === true,
  };
}

function tagExists(
  runner: CommandRunner,
  cwd: string,
  env: Record<string, string | undefined>,
  tagName: string,
): boolean {
  const res = runner(
    ["git", "rev-parse", "-q", "--verify", `refs/tags/${tagName}`],
    { cwd, env },
  );
  return res.exitCode === 0;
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

/**
 * 統合 CI リリース処理（タグ作成・GitHub Release 更新・npm / crates.io 公開判定および実行）
 */
export async function runCiRelease(
  options: CiReleaseOptions = {},
): Promise<CiReleaseResult> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const runner = options.runCommand ?? defaultRunCommand;
  const fetchRegistry = options.fetchRegistry ?? defaultFetchRegistry;
  const dryRun = options.dryRun === true;
  const outputPath = options.outputPath ?? env.GITHUB_OUTPUT;
  const prereleaseMode = normalizePrereleaseMode(options.prerelease);
  const deployTargetMode = normalizeDeployTargetMode(options.deployTarget);

  if (options.draft && options.finalize) {
    throw new Error("--draft と --finalize は同時に指定できません");
  }

  // Fail-Closed: Private 必須リポジトリはすべての処理に先立って検証する
  if (options.requirePrivate) {
    assertPrivateRepository(runner, cwd, env);
  }

  const targets = detectVersionTargets(cwd);
  const manifestVersion = assertConsistentVersions(targets);
  parseSemver(manifestVersion);

  // crates.io 専用公開ステップ（OIDC トークン発行直後に呼び出される）
  if (options.publishCratesOnly) {
    const stableVersion = assertStableVersion(manifestVersion);
    if (!targets.cargoTomlPath || !targets.crateName || !targets.cargoDir) {
      throw new Error(
        "--publish-crates-only には Cargo.toml の [package] name が必要です",
      );
    }
    const alreadyPublished = await isCratesVersionPublished(
      targets.crateName,
      stableVersion,
      fetchRegistry,
    );
    if (alreadyPublished) {
      console.log(
        `[ci-release] crates.io に ${targets.crateName} v${stableVersion} は公開済みのためスキップします。`,
      );
      return {
        skipped: true,
        reason: "crates.io に公開済み",
        tagName: `v${stableVersion}`,
        version: stableVersion,
        isPrerelease: false,
        tagCreated: false,
        releaseUpdated: false,
        releaseId: null,
        deployTarget: "none",
        npmPublished: false,
        cratesPublished: false,
        shouldPublishCrates: false,
      };
    }

    if (dryRun) {
      console.log(
        `[ci-release][dry-run] cargo publish (${targets.crateName} v${stableVersion})`,
      );
    } else {
      runCheckedCommand(
        runner,
        ["cargo", "publish"],
        { cwd: targets.cargoDir, env },
        "cargo publish",
      );
      console.log(
        `[ci-release] crates.io へ ${targets.crateName} v${stableVersion} を公開しました。`,
      );
    }

    return {
      skipped: false,
      tagName: `v${stableVersion}`,
      version: stableVersion,
      isPrerelease: false,
      tagCreated: false,
      releaseUpdated: false,
      releaseId: null,
      deployTarget: "none",
      npmPublished: false,
      cratesPublished: !dryRun,
      shouldPublishCrates: false,
    };
  }

  const eventName =
    env.GITHUB_EVENT_NAME ?? env.EVENT_NAME ?? "workflow_dispatch";
  const githubRef = env.GITHUB_REF ?? "";
  const refName = env.GITHUB_REF_NAME ?? env.REF_NAME ?? "";

  // Draft Release のアトミック公開ステップ（Tauri 等で全 OS アセット添付後に実行）
  if (options.finalize) {
    const releaseId = assertValidReleaseId(options.releaseId);
    const repo = resolveGithubRepository(env);
    const rawTag =
      (options.tag ?? "").trim() ||
      (githubRef.startsWith("refs/tags/")
        ? githubRef.slice("refs/tags/".length)
        : `v${manifestVersion}`);
    const tagName = assertSafeGitRef(rawTag, "タグ名");
    const version = tagName.replace(/^v/, "");
    parseSemver(version);
    const isPrerelease = resolvePrereleaseFlag(
      tagName,
      version,
      prereleaseMode,
    );

    if (options.fixUpdaterJson) {
      fixUpdaterLatestJson({
        runner,
        cwd,
        env,
        repo,
        releaseId,
        tagName,
        dryRun,
      });
    }

    if (dryRun) {
      console.log(
        `[ci-release][dry-run] gh api -X PATCH /repos/${repo}/releases/${releaseId} (draft=false, prerelease=${isPrerelease})`,
      );
    } else {
      runCheckedCommand(
        runner,
        [
          "gh",
          "api",
          "-X",
          "PATCH",
          `/repos/${repo}/releases/${releaseId}`,
          "-F",
          "draft=false",
          "-F",
          `prerelease=${isPrerelease}`,
        ],
        { cwd, env },
        `GitHub Draft Release 公開 (${tagName}, id=${releaseId})`,
      );
      console.log(
        `[ci-release] Draft Release ${tagName} (id=${releaseId}) を公開しました (prerelease=${isPrerelease})。`,
      );
    }

    const deployTarget = resolveDeployTarget({
      eventName,
      githubRef,
      skipped: false,
      isPrerelease,
      version,
      mode: deployTargetMode,
    });
    writeOutputs(outputPath, {
      skipped: false,
      tag_name: tagName,
      version,
      is_prerelease: isPrerelease,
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
      tagCreated: false,
      releaseUpdated: !dryRun,
      releaseId,
      deployTarget,
      npmPublished: false,
      cratesPublished: false,
      shouldPublishCrates: false,
    };
  }

  let tagName: string;
  let version: string;
  let shouldCreateTag = false;

  if (eventName === "push" && githubRef === "refs/heads/prime") {
    version = manifestVersion;
    tagName = assertSafeGitRef(`v${version}`, "タグ名");
    if (tagExists(runner, cwd, env, tagName)) {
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
          githubRef,
          skipped: true,
          isPrerelease: isPre,
          version,
          mode: deployTargetMode,
        });
        console.log(
          `[ci-release] タグ ${tagName} は過去コミットで作成済みのためリリース処理をスキップします。`,
        );
        writeOutputs(outputPath, {
          skipped: true,
          tag_name: tagName,
          version,
          is_prerelease: isPre,
          tag_created: false,
          release_id: "",
          deploy_target: deployTarget,
          should_publish_crates: false,
        });
        return {
          skipped: true,
          reason: `タグ ${tagName} が既に存在`,
          tagName,
          version,
          isPrerelease: isPre,
          tagCreated: false,
          releaseUpdated: false,
          releaseId: null,
          deployTarget,
          npmPublished: false,
          cratesPublished: false,
          shouldPublishCrates: false,
        };
      }
      console.log(
        `[ci-release] タグ ${tagName} は現在の HEAD に作成済みのため、タグ作成をスキップして未完了の公開処理を続行します。`,
      );
      shouldCreateTag = false;
    } else {
      shouldCreateTag = true;
    }
  } else if (eventName === "push") {
    const resolvedTag =
      refName ||
      (githubRef.startsWith("refs/tags/")
        ? githubRef.slice("refs/tags/".length)
        : "");
    if (!resolvedTag) {
      throw new Error(
        "push イベントから対象タグ名（GITHUB_REF_NAME / GITHUB_REF）を解決できませんでした",
      );
    }
    tagName = assertSafeGitRef(resolvedTag, "タグ名");
    version = tagName.replace(/^v/, "");
    parseSemver(version);
    shouldCreateTag = false;
  } else {
    // workflow_dispatch またはローカル手動実行
    if (githubRef.startsWith("refs/tags/")) {
      tagName = assertSafeGitRef(
        githubRef.slice("refs/tags/".length),
        "タグ名",
      );
      version = tagName.replace(/^v/, "");
      parseSemver(version);
      shouldCreateTag = false;
    } else {
      version = manifestVersion;
      tagName = assertSafeGitRef(`v${version}`, "タグ名");
      shouldCreateTag = !tagExists(runner, cwd, env, tagName);
    }
  }

  // 第 1・第 2 防衛線: SemVer プレリリース版は --prerelease=false 指定時でも強制的にプレリリース扱いとする
  const isPrerelease = resolvePrereleaseFlag(tagName, version, prereleaseMode);
  const releaseTitle = formatReleaseTitle(tagName, options.titlePrefix);

  // タグ作成・push
  let tagCreated = false;
  if (shouldCreateTag) {
    if (dryRun) {
      console.log(
        `[ci-release][dry-run] git tag -a ${tagName} -m "Release ${tagName}" && git push origin refs/tags/${tagName}`,
      );
    } else {
      runCheckedCommand(
        runner,
        [
          "git",
          "-c",
          "user.name=github-actions[bot]",
          "-c",
          "user.email=41898282+github-actions[bot]@users.noreply.github.com",
          "tag",
          "-a",
          tagName,
          "-m",
          `Release ${tagName}`,
        ],
        { cwd, env },
        `Git タグ作成 (${tagName})`,
      );
      runCheckedCommand(
        runner,
        ["git", "push", "origin", `refs/tags/${tagName}`],
        { cwd, env },
        `Git タグ push (${tagName})`,
      );
      tagCreated = true;
      console.log(
        `[ci-release] 注釈付きタグ ${tagName} を作成・push しました。`,
      );
    }
  }

  // リリースノート生成および GitHub Release 作成・更新
  let releaseUpdated = false;
  let releaseId: string | null = null;
  const rawNotes = options.generateNotes
    ? options.generateNotes({ cwd, tag: tagName })
    : generateReleaseNotesFromGit({ cwd, tag: tagName });
  const notesBody =
    rawNotes.trim().length > 0
      ? `${rawNotes.trim()}\n`
      : `Release ${tagName}\n`;

  if (options.draft) {
    // Tauri 等のマルチ OS ビルド前段階: 単一 Draft Release を先行作成し release_id を確定させる
    const repo = resolveGithubRepository(env);
    if (dryRun) {
      releaseId = "0";
      console.log(
        `[ci-release][dry-run] Draft Release 作成/更新 ${releaseTitle} (tag=${tagName}, prerelease=${isPrerelease})`,
      );
    } else {
      const listRes = runCheckedCommand(
        runner,
        ["gh", "api", `/repos/${repo}/releases`, "--paginate", "--slurp"],
        { cwd, env },
        `GitHub Releases 一覧取得 (${repo})`,
      );
      const pages = JSON.parse(listRes.stdout || "[]") as unknown;
      const flatReleases = Array.isArray(pages)
        ? (pages as unknown[]).flatMap((p) => (Array.isArray(p) ? p : [p]))
        : [];
      const existing = flatReleases.find(
        (r): r is { id: number | string; tag_name?: string } =>
          Boolean(
            r &&
            typeof r === "object" &&
            (r as { tag_name?: unknown }).tag_name === tagName &&
            (r as { id?: unknown }).id != null,
          ),
      );

      const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ank-ci-draft-"));
      const payloadPath = path.join(tmpDir, "payload.json");
      try {
        const payload: Record<string, unknown> = {
          tag_name: tagName,
          name: releaseTitle,
          body: notesBody,
          draft: true,
          prerelease: isPrerelease,
        };
        const targetSha = (env.GITHUB_SHA ?? "").trim();
        if (targetSha.length > 0) {
          payload.target_commitish = targetSha;
        }
        writeFileSync(payloadPath, JSON.stringify(payload), "utf8");

        if (existing) {
          const existingId = assertValidReleaseId(String(existing.id));
          runCheckedCommand(
            runner,
            [
              "gh",
              "api",
              "-X",
              "PATCH",
              `/repos/${repo}/releases/${existingId}`,
              "--input",
              payloadPath,
              "--jq",
              ".id",
            ],
            { cwd, env },
            `GitHub Draft Release 更新 (${tagName}, id=${existingId})`,
          );
          releaseId = existingId;
        } else {
          const createRes = runCheckedCommand(
            runner,
            [
              "gh",
              "api",
              "-X",
              "POST",
              `/repos/${repo}/releases`,
              "--input",
              payloadPath,
              "--jq",
              ".id",
            ],
            { cwd, env },
            `GitHub Draft Release 作成 (${tagName})`,
          );
          releaseId = assertValidReleaseId(createRes.stdout);
        }
        releaseUpdated = true;
        console.log(
          `[ci-release] Draft Release ${releaseTitle} (id=${releaseId}, prerelease=${isPrerelease}) を準備しました。`,
        );
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  } else if (dryRun) {
    console.log(
      `[ci-release][dry-run] gh release create/edit ${tagName} (title=${releaseTitle}, prerelease=${isPrerelease})`,
    );
  } else {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ank-ci-release-"));
    const notesPath = path.join(tmpDir, "notes.md");
    try {
      writeFileSync(notesPath, notesBody, "utf8");
      const viewRes = runner(["gh", "release", "view", tagName], { cwd, env });
      if (viewRes.exitCode === 0) {
        runCheckedCommand(
          runner,
          [
            "gh",
            "release",
            "edit",
            tagName,
            "--title",
            releaseTitle,
            "--notes-file",
            notesPath,
            isPrerelease ? "--prerelease" : "--prerelease=false",
          ],
          { cwd, env },
          `GitHub Release 更新 (${tagName})`,
        );
      } else {
        const createArgs = [
          "gh",
          "release",
          "create",
          tagName,
          "--title",
          releaseTitle,
          "--notes-file",
          notesPath,
        ];
        if (isPrerelease) {
          createArgs.push("--prerelease");
        }
        runCheckedCommand(
          runner,
          createArgs,
          { cwd, env },
          `GitHub Release 作成 (${tagName})`,
        );
      }
      releaseUpdated = true;
      console.log(
        `[ci-release] GitHub Release ${releaseTitle} を公開しました (prerelease=${isPrerelease})。`,
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 第 3 防衛線: 外部レジストリ公開は安定版かつ非プレリリース時のみ許可
  let npmPublished = false;
  let cratesPublished = false;
  let shouldPublishCrates = false;

  if (isPrerelease) {
    if (options.npm || options.crates) {
      console.log(
        `[ci-release] プレリリース版 (${tagName}) のため、外部レジストリ（npm / crates.io）への公開をスキップします。`,
      );
    }
  } else {
    if (options.npm) {
      const stableVersion = assertStableVersion(version);
      if (!targets.packageJsonPath) {
        throw new Error("--npm の実行には package.json が必要です");
      }
      const pkgMeta = readPackageJsonMeta(targets.packageJsonPath);
      if (pkgMeta.isPrivate) {
        console.log(
          `[ci-release] package.json が "private": true のため npm 公開をスキップします。`,
        );
      } else {
        if (!pkgMeta.name) {
          throw new Error("package.json の name フィールドが未設定です");
        }
        const alreadyPublished = await isNpmVersionPublished(
          pkgMeta.name,
          stableVersion,
          fetchRegistry,
        );
        if (alreadyPublished) {
          console.log(
            `[ci-release] npm に ${pkgMeta.name}@${stableVersion} は公開済みのためスキップします。`,
          );
        } else if (dryRun) {
          console.log(
            `[ci-release][dry-run] npm publish --access public (${pkgMeta.name}@${stableVersion})`,
          );
        } else {
          runCheckedCommand(
            runner,
            ["npm", "publish", "--access", "public"],
            { cwd, env },
            `npm publish (${pkgMeta.name}@${stableVersion})`,
          );
          npmPublished = true;
          console.log(
            `[ci-release] npm へ ${pkgMeta.name}@${stableVersion} を公開しました。`,
          );
        }
      }
    }

    if (options.crates) {
      const stableVersion = assertStableVersion(version);
      if (!targets.cargoTomlPath || !targets.crateName || !targets.cargoDir) {
        throw new Error(
          "--crates の実行には Cargo.toml の [package] name が必要です",
        );
      }
      const alreadyPublished = await isCratesVersionPublished(
        targets.crateName,
        stableVersion,
        fetchRegistry,
      );
      if (alreadyPublished) {
        console.log(
          `[ci-release] crates.io に ${targets.crateName} v${stableVersion} は公開済みのためスキップします。`,
        );
      } else if (env.CARGO_REGISTRY_TOKEN) {
        if (dryRun) {
          console.log(
            `[ci-release][dry-run] cargo publish (${targets.crateName} v${stableVersion})`,
          );
        } else {
          runCheckedCommand(
            runner,
            ["cargo", "publish"],
            { cwd: targets.cargoDir, env },
            `cargo publish (${targets.crateName} v${stableVersion})`,
          );
          cratesPublished = true;
          console.log(
            `[ci-release] crates.io へ ${targets.crateName} v${stableVersion} を公開しました。`,
          );
        }
      } else {
        // GitHub Actions の次ステップ（rust-lang/crates-io-auth-action）へ公開必要フラグを引き渡す
        shouldPublishCrates = true;
        console.log(
          `[ci-release] crates.io への公開が必要です (${targets.crateName} v${stableVersion})。should_publish_crates=true を出力します。`,
        );
      }
    }
  }

  const deployTarget = resolveDeployTarget({
    eventName,
    githubRef,
    skipped: false,
    isPrerelease,
    version,
    mode: deployTargetMode,
  });

  writeOutputs(outputPath, {
    skipped: false,
    tag_name: tagName,
    version,
    is_prerelease: isPrerelease,
    tag_created: tagCreated,
    release_id: releaseId ?? "",
    deploy_target: deployTarget,
    should_publish_crates: shouldPublishCrates,
  });

  return {
    skipped: false,
    tagName,
    version,
    isPrerelease,
    tagCreated,
    releaseUpdated,
    releaseId,
    deployTarget,
    npmPublished,
    cratesPublished,
    shouldPublishCrates,
  };
}

/**
 * `ank-dev assert-stable` CLI エントリポイント
 */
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
  const version =
    parsed.positionals[0] ??
    assertConsistentVersions(detectVersionTargets(cwd));
  const stable = assertStableVersion(version);
  console.log(`[assert-stable] 安定版バージョンを確認しました: ${stable}`);
}

/**
 * `ank-dev ci-release` / `ank-ci-release` CLI エントリポイント
 */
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
