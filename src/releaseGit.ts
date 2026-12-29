/**
 * `ank-release` 向けの Git 検査・タグ検証・原子的 push・完了メッセージ組み立てヘルパー
 *
 * `src/release.ts` から一方向に参照され、作業ツリー汚染の Fail-Closed 検知や
 * コミット・注釈付きタグの原子的送信、運用実態に沿った完了案内生成を担う。
 */

import { parseSemver } from "./semver.ts";

/** リリース処理を許可する既定ブランチ一覧（`prime` および `lts/v<MAJOR>`） */
export const DEFAULT_ALLOWED_RELEASE_BRANCHES: readonly string[] = [
  "prime",
  "lts/v*",
];

const LTS_BRANCH_RE = /^lts\/v(0|[1-9]\d*)$/;

/** リリース元ブランチの種別解析結果 */
export interface ReleaseBranchInfo {
  /** 検証対象のブランチ名 */
  branch: string;
  /** `lts/v<MAJOR>` ブランチか */
  isLts: boolean;
  /** `lts/v<MAJOR>` のメジャー番号（非 LTS は `null`） */
  ltsMajor: number | null;
}

/** 外部コマンド実行オプション */
export interface ReleaseCmdOptions {
  /** 実行時カレントディレクトリ */
  cwd: string;
  /** 標準出力・標準エラーを捕捉して返すか（既定: `false` で親プロセスへ継承） */
  capture?: boolean;
}

/** バージョン更新完了案内メッセージ生成パラメータ */
export interface BumpCompletionParams {
  /** 更新後バージョン（先頭 `v` なし） */
  nextVersion: string;
  /** 現在のブランチ名 */
  branch: string;
  /** `--tag` によりローカルで注釈付きタグを作成したか */
  tagged: boolean;
  /** `--no-push` により push をスキップしたか */
  noPush: boolean;
}

/** パス区切りを POSIX `/` 形式へ正規化する */
export function normalizePosixPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

/** 外部コマンドを同期実行し、非ゼロ終了時は例外を送出する */
export function runCmd(cmd: string[], options: ReleaseCmdOptions): string {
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

/**
 * `git status --porcelain=v1 --untracked-files=all -z` の生出力を POSIX 正規化パス配列へ変換する
 *
 * リネーム（`R`）・コピー（`C`）の移動元トークンも漏れなく含め、重複除去・昇順ソートして返す。
 */
export function parsePorcelainStatusZ(output: string): string[] {
  if (output.length === 0) return [];
  const tokens = output.split("\0");
  const dirty = new Set<string>();

  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0] ?? "";
    const y = entry[1] ?? "";
    const primaryPath = normalizePosixPath(entry.slice(3));
    if (primaryPath) {
      dirty.add(primaryPath);
    }
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      const origToken = tokens[i + 1];
      if (origToken) {
        const origPath = normalizePosixPath(origToken);
        if (origPath) {
          dirty.add(origPath);
        }
        i++;
      }
    }
  }

  return Array.from(dirty).sort();
}

/** 作業ツリーに存在する未コミット変更・未追跡ファイル一覧（POSIX 正規化済み）を返す */
export function listDirtyWorkingTreePaths(cwd: string): string[] {
  const proc = Bun.spawnSync(
    ["git", "status", "--porcelain=v1", "--untracked-files=all", "-z"],
    {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(
      `作業ツリー状態の取得に失敗しました (git status)${stderr ? `: ${stderr}` : ""}`,
    );
  }
  const stdout = new TextDecoder().decode(proc.stdout);
  return parsePorcelainStatusZ(stdout);
}

/** 作業ツリーがクリーンであることを検証し、差分があれば変更一覧を含めて例外を送出する */
export function ensureCleanWorkingTree(cwd: string): void {
  const dirtyPaths = listDirtyWorkingTreePaths(cwd);
  if (dirtyPaths.length > 0) {
    throw new Error(
      "未コミットの変更が残っています。先に変更をコミットまたは退避してから実行してください。\n" +
        dirtyPaths.join("\n"),
    );
  }
}

/** HEAD がブランチにアタッチされていることを検証し、現在ブランチ名を返す */
export function ensureAttachedBranch(cwd: string): string {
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

/** ブランチ名が `lts/v<MAJOR>` 形式か解析し、該当時はメジャー番号を返す */
export function parseLtsBranchMajor(branch: string): number | null {
  const match = LTS_BRANCH_RE.exec(branch.trim());
  return match ? Number(match[1]) : null;
}

/** 指定ブランチがリリース許可一覧に一致するか判定する */
export function isAllowedReleaseBranch(
  branch: string,
  allowedBranches: readonly string[] = DEFAULT_ALLOWED_RELEASE_BRANCHES,
): boolean {
  const trimmed = branch.trim();
  if (!trimmed) return false;
  const effective =
    allowedBranches.length > 0
      ? allowedBranches
      : DEFAULT_ALLOWED_RELEASE_BRANCHES;
  for (const pattern of effective) {
    const rule = pattern.trim();
    if (!rule) continue;
    if (rule === "lts/v*") {
      if (parseLtsBranchMajor(trimmed) !== null) return true;
      continue;
    }
    if (trimmed === rule) return true;
  }
  return false;
}

/** リリース許可ブランチおよび LTS メジャー番号整合を検証する */
export function assertAllowedReleaseBranch(params: {
  branch: string;
  versions?: readonly string[];
  allowedBranches?: readonly string[];
}): ReleaseBranchInfo {
  const branch = params.branch.trim();
  const allowed =
    params.allowedBranches && params.allowedBranches.length > 0
      ? params.allowedBranches
      : DEFAULT_ALLOWED_RELEASE_BRANCHES;

  if (!isAllowedReleaseBranch(branch, allowed)) {
    throw new Error(
      `ブランチ "${branch || "(不明)"}" ではリリース処理を実行できません。許可ブランチ（${allowed.join(", ")}）へ切り替えてから実行してください。`,
    );
  }

  const ltsMajor = parseLtsBranchMajor(branch);
  if (ltsMajor !== null && params.versions) {
    for (const rawVersion of params.versions) {
      const normalized = rawVersion.trim().replace(/^v/, "");
      const parsed = parseSemver(normalized);
      if (parsed.major !== ltsMajor) {
        throw new Error(
          `LTS ブランチ "${branch}" ではメジャーバージョン ${ltsMajor}.x.x のみリリースできます（対象: v${normalized}）。`,
        );
      }
    }
  }

  return {
    branch,
    isLts: ltsMajor !== null,
    ltsMajor,
  };
}

/** ローカルリポジトリに同名タグが存在しないことを検証する */
export function ensureNoLocalTag(cwd: string, tag: string): void {
  const existingTag = runCmd(["git", "tag", "-l", "--", tag], {
    cwd,
    capture: true,
  });
  if (existingTag.split(/\r?\n/).includes(tag)) {
    throw new Error(
      `タグ ${tag} は既に存在します。先にバージョンを上げてからリリースしてください。`,
    );
  }
}

/** リモート `origin` に同名タグが存在しないことを検証する */
export function ensureNoRemoteTag(cwd: string, tag: string): void {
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

/** 指定ファイルが Git 追跡対象かどうかを判定する */
export function isGitTracked(cwd: string, relPath: string): boolean {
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

/** ステージング済みの指定ファイルを静かにアンステージする */
export function unstageFilesQuietly(
  cwd: string,
  relPaths: readonly string[],
): void {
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

/** 注釈付きタグ（`Release <tag>`）を作成する */
export function createAnnotatedTag(cwd: string, tag: string): void {
  runCmd(["git", "tag", "-a", tag, "-m", `Release ${tag}`], { cwd });
}

/** 現在ブランチの `HEAD` のみを `origin` へ push する */
export function pushHead(cwd: string): void {
  runCmd(["git", "push", "origin", "HEAD"], { cwd });
}

/** `HEAD` と指定タグを `git push --atomic` の単一コマンドで `origin` へ原子的に push する */
export function pushHeadAndTagAtomically(cwd: string, tag: string): void {
  runCmd(["git", "push", "--atomic", "origin", "HEAD", tag], { cwd });
}

/** バージョン更新完了時の案内メッセージを `--tag`・`--no-push`・現在ブランチに応じて組み立てる */
export function formatBumpCompletionMessages(
  params: BumpCompletionParams,
): string[] {
  const tag = `v${params.nextVersion}`;
  const isPrime = params.branch === "prime";
  const isLts = parseLtsBranchMajor(params.branch) !== null;
  const isReleaseBranch = isPrime || isLts;

  if (params.tagged) {
    if (!params.noPush) {
      return [
        `コミットと注釈付きタグ ${tag} を origin へ原子的に push しました。`,
        isReleaseBranch
          ? `完了！タグ ${tag} の公開ワークフロー（GitHub Actions）が開始されます。`
          : `完了！ブランチ ${params.branch} でタグ ${tag} を push しました。通常の統合 CI 運用では prime 反映時に ci-release が自動でタグ作成・公開するため、二重実行にご注意ください。`,
      ];
    }
    return [
      "--no-push 指定のため push をスキップしました。",
      isReleaseBranch
        ? `完了！ローカルにコミットと注釈付きタグ ${tag} を作成済みです。反映する場合は \`git push --atomic origin HEAD ${tag}\` を実行してください。`
        : `完了！ローカル（${params.branch}）にコミットと注釈付きタグ ${tag} を作成済みです。直接公開する場合は \`git push --atomic origin HEAD ${tag}\` を実行し、通常の統合 CI 運用ではタグを push せず PR を prime へマージして ci-release に任せてください。`,
    ];
  }

  if (!params.noPush) {
    if (isLts) {
      return [
        "変更を origin へ push しました。",
        `完了！LTS ブランチ ${params.branch} 反映時に統合 CI（ci-release）が現行 Latest を上書きせずに自動でタグ作成・公開します。手動の \`bun run release release\` は不要です。`,
      ];
    }
    if (isPrime) {
      return [
        "変更を origin へ push しました。",
        "完了！通常の統合 CI 運用では prime 反映時に ci-release が自動でタグ作成・公開するため、手動の `bun run release release` は不要です。統合 CI を導入していない場合のみ `bun run release release`（または `ank-release release`）を実行してください。",
      ];
    }
    return [
      "変更を origin へ push しました。",
      "完了！PR を prime へマージすると、通常の統合 CI 運用では ci-release が自動でタグ作成・公開するため、手動の `bun run release release` は不要です。統合 CI を導入していない場合のみ、マージ後に `bun run release release`（または `ank-release release`）を実行してください。",
    ];
  }

  return [
    "--no-push 指定のため push をスキップしました。",
    isReleaseBranch
      ? `完了！${params.branch} へ push 後、通常の統合 CI 運用では ci-release が自動でタグ作成・公開するため、手動の \`bun run release release\` は不要です。統合 CI を導入していない場合のみ \`bun run release release\`（または \`ank-release release\`）を実行してください。`
      : `完了！ブランチ ${params.branch} を push して PR を prime へマージすると、通常の統合 CI 運用では ci-release が自動でタグ作成・公開するため、手動の \`bun run release release\` は不要です。統合 CI を導入していない場合のみ、マージ後に \`bun run release release\`（または \`ank-release release\`）を実行してください。`,
  ];
}
