/** CI リリース向け GitHub API / GitHub Release 操作ヘルパー */

import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CommandRunner } from "./processRunner.ts";
import { runCheckedCommand } from "./processRunner.ts";

/** GitHub 操作共通パラメータ */
export interface GithubActionContext {
  /** 外部コマンド実行関数 */
  runner: CommandRunner;
  /** 対象リポジトリのルートディレクトリ */
  cwd: string;
  /** 実行時環境変数マップ */
  env: Record<string, string | undefined>;
}

/** GitHub Release 作成・更新パラメータ */
export interface ReleasePublishParams extends GithubActionContext {
  /** 対象タグ名 */
  tagName: string;
  /** Release タイトル */
  releaseTitle: string;
  /** Release 本文（Markdown） */
  notesBody: string;
  /** プレリリース扱いとするか */
  isPrerelease: boolean;
  /** LTS ブランチリリースとして現行 Latest を上書きしないか */
  isLts?: boolean;
  /** 外部コマンドを実行せずログ出力のみ行うか */
  dryRun: boolean;
}

/** `latest.json` URL 書き換えパラメータ */
export interface FixUpdaterJsonParams extends GithubActionContext {
  /** `owner/repo` 形式のリポジトリ名 */
  repo: string;
  /** 対象 GitHub Release ID */
  releaseId: string;
  /** 参照先へ埋め込むタグ名 */
  tagName: string;
  /** 外部コマンドを実行せずログ出力のみ行うか */
  dryRun: boolean;
}

/** Draft Release 公開（finalize）パラメータ */
export interface FinalizeReleaseParams extends GithubActionContext {
  /** 対象 GitHub Release ID */
  releaseId: string;
  /** 対象タグ名 */
  tagName: string;
  /** プレリリース扱いとするか */
  isPrerelease: boolean;
  /** LTS ブランチリリースとして現行 Latest を上書きしないか */
  isLts?: boolean;
  /** `latest.json` の URL 書き換えを行うか */
  fixUpdaterJson: boolean;
  /** 外部コマンドを実行せずログ出力のみ行うか */
  dryRun: boolean;
}

/** GitHub Actions の `GITHUB_OUTPUT` 形式で行を追記する */
export function writeGithubOutputs(
  outputPath: string | undefined,
  entries: Record<string, string | boolean>,
): void {
  if (!outputPath) return;
  const lines = Object.entries(entries).map(
    ([key, value]) => `${key}=${String(value)}`,
  );
  appendFileSync(outputPath, `${lines.join("\n")}\n`, "utf8");
}

/** Release ID / Asset ID が安全な数値文字列であることを検証する */
export function assertValidReleaseId(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`不正な release_id です: ${raw ?? "(空)"}`);
  }
  return trimmed;
}

/** `GITHUB_REPOSITORY` 環境変数から `owner/repo` を検証して返す */
function resolveGithubRepository(
  env: Record<string, string | undefined>,
): string {
  const repo = (env["GITHUB_REPOSITORY"] ?? "").trim();
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
    throw new Error(
      `GITHUB_REPOSITORY が未設定または不正です: ${repo || "(空)"}`,
    );
  }
  return repo;
}

/** リポジトリが Private であることを Fail-Closed で検証する */
export function assertPrivateRepository(ctx: GithubActionContext): void {
  const repo = resolveGithubRepository(ctx.env);
  const res = runCheckedCommand(
    ctx.runner,
    ["gh", "api", `/repos/${repo}`, "--jq", ".private"],
    { cwd: ctx.cwd, env: ctx.env },
    `Private リポジトリ検証 (${repo})`,
  );
  if (res.stdout.trim() !== "true") {
    throw new Error(
      `UNLICENSED リポジトリ (${repo}) が Private ではないためリリースを緊急中止します`,
    );
  }
  console.log(`[ci-release] Private リポジトリ検証 OK: ${repo}`);
}

/** リリースタイトルを接頭辞付きで整形する */
export function formatReleaseTitle(
  tagName: string,
  titlePrefix: string | undefined,
): string {
  const prefix = (titlePrefix ?? "").trim();
  return prefix.length > 0 ? `${prefix} ${tagName}` : tagName;
}

/** Draft Release に添付された `latest.json` のダウンロード URL を該当タグ配下へ書き換える */
function fixUpdaterLatestJson(params: FixUpdaterJsonParams): void {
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
  if (
    !targetAsset ||
    (typeof targetAsset.id !== "number" && typeof targetAsset.id !== "string")
  ) {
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

/** 単一 Draft Release を作成または更新して `release_id` を返す */
export function createOrUpdateDraftRelease(params: ReleasePublishParams): {
  releaseId: string;
  updated: boolean;
} {
  const repo = resolveGithubRepository(params.env);
  if (params.dryRun) {
    console.log(
      `[ci-release][dry-run] Draft Release 作成/更新 ${params.releaseTitle} (tag=${params.tagName}, prerelease=${params.isPrerelease})`,
    );
    return { releaseId: "0", updated: false };
  }

  const listRes = runCheckedCommand(
    params.runner,
    ["gh", "api", `/repos/${repo}/releases`, "--paginate", "--slurp"],
    { cwd: params.cwd, env: params.env },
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
        (r as { tag_name?: unknown }).tag_name === params.tagName &&
        (r as { id?: unknown }).id != null,
      ),
  );

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ank-ci-draft-"));
  const payloadPath = path.join(tmpDir, "payload.json");
  try {
    const payload: Record<string, unknown> = {
      tag_name: params.tagName,
      name: params.releaseTitle,
      body: params.notesBody,
      draft: true,
      prerelease: params.isPrerelease,
    };
    if (params.isLts) {
      payload["make_latest"] = "false";
    }
    const targetSha = (params.env["GITHUB_SHA"] ?? "").trim();
    if (targetSha.length > 0) {
      payload["target_commitish"] = targetSha;
    }
    writeFileSync(payloadPath, JSON.stringify(payload), "utf8");

    let releaseId: string;
    if (existing) {
      const existingId = assertValidReleaseId(String(existing.id));
      runCheckedCommand(
        params.runner,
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
        { cwd: params.cwd, env: params.env },
        `GitHub Draft Release 更新 (${params.tagName}, id=${existingId})`,
      );
      releaseId = existingId;
    } else {
      const createRes = runCheckedCommand(
        params.runner,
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
        { cwd: params.cwd, env: params.env },
        `GitHub Draft Release 作成 (${params.tagName})`,
      );
      releaseId = assertValidReleaseId(createRes.stdout);
    }
    console.log(
      `[ci-release] Draft Release ${params.releaseTitle} (id=${releaseId}, prerelease=${params.isPrerelease}) を準備しました。`,
    );
    return { releaseId, updated: true };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Draft Release をアトミックに公開する */
export function finalizeDraftRelease(params: FinalizeReleaseParams): boolean {
  const releaseId = assertValidReleaseId(params.releaseId);
  const repo = resolveGithubRepository(params.env);

  if (params.fixUpdaterJson) {
    fixUpdaterLatestJson({
      runner: params.runner,
      cwd: params.cwd,
      env: params.env,
      repo,
      releaseId,
      tagName: params.tagName,
      dryRun: params.dryRun,
    });
  }

  if (params.dryRun) {
    console.log(
      `[ci-release][dry-run] gh api -X PATCH /repos/${repo}/releases/${releaseId} (draft=false, prerelease=${params.isPrerelease}${params.isLts ? ", make_latest=false" : ""})`,
    );
    return false;
  }

  const patchArgs = [
    "gh",
    "api",
    "-X",
    "PATCH",
    `/repos/${repo}/releases/${releaseId}`,
    "-F",
    "draft=false",
    "-F",
    `prerelease=${params.isPrerelease}`,
  ];
  if (params.isLts) {
    patchArgs.push("-f", "make_latest=false");
  }
  runCheckedCommand(
    params.runner,
    patchArgs,
    { cwd: params.cwd, env: params.env },
    `GitHub Draft Release 公開 (${params.tagName}, id=${releaseId})`,
  );
  console.log(
    `[ci-release] Draft Release ${params.tagName} (id=${releaseId}) を公開しました (prerelease=${params.isPrerelease})。`,
  );
  return true;
}

/** 通常の GitHub Release を作成または更新する */
export function createOrEditRelease(params: ReleasePublishParams): boolean {
  if (params.dryRun) {
    console.log(
      `[ci-release][dry-run] gh release create/edit ${params.tagName} (title=${params.releaseTitle}, prerelease=${params.isPrerelease})`,
    );
    return false;
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ank-ci-release-"));
  const notesPath = path.join(tmpDir, "notes.md");
  try {
    writeFileSync(notesPath, params.notesBody, "utf8");
    const viewRes = params.runner(["gh", "release", "view", params.tagName], {
      cwd: params.cwd,
      env: params.env,
    });
    if (viewRes.exitCode === 0) {
      const editArgs = [
        "gh",
        "release",
        "edit",
        params.tagName,
        "--title",
        params.releaseTitle,
        "--notes-file",
        notesPath,
        params.isPrerelease ? "--prerelease" : "--prerelease=false",
      ];
      if (params.isLts) {
        editArgs.push("--latest=false");
      }
      runCheckedCommand(
        params.runner,
        editArgs,
        { cwd: params.cwd, env: params.env },
        `GitHub Release 更新 (${params.tagName})`,
      );
    } else {
      const createArgs = [
        "gh",
        "release",
        "create",
        params.tagName,
        "--title",
        params.releaseTitle,
        "--notes-file",
        notesPath,
      ];
      if (params.isPrerelease) {
        createArgs.push("--prerelease");
      }
      if (params.isLts) {
        createArgs.push("--latest=false");
      }
      runCheckedCommand(
        params.runner,
        createArgs,
        { cwd: params.cwd, env: params.env },
        `GitHub Release 作成 (${params.tagName})`,
      );
    }
    console.log(
      `[ci-release] GitHub Release ${params.releaseTitle} を公開しました (prerelease=${params.isPrerelease})。`,
    );
    return true;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
