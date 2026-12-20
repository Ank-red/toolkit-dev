/**
 * `ank-release` 向けの Git 検査・タグ検証・原子的 push・完了メッセージ組み立てヘルパー
 *
 * `src/release.ts` から一方向に参照され、作業ツリー汚染の Fail-Closed 検知や
 * コミット・注釈付きタグの原子的送信、運用実態に沿った完了案内生成を担う。
 */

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

/**
 * パス区切りを POSIX `/` 形式へ正規化する
 */
export function normalizePosixPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

/**
 * 外部コマンドを同期実行し、非ゼロ終了時は例外を送出する
 */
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

/**
 * 作業ツリーに存在する未コミット変更・未追跡ファイル一覧（POSIX 正規化済み）を返す
 */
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

/**
 * 作業ツリーがクリーンであることを検証し、差分があれば変更一覧を含めて例外を送出する
 */
export function ensureCleanWorkingTree(cwd: string): void {
  const dirtyPaths = listDirtyWorkingTreePaths(cwd);
  if (dirtyPaths.length > 0) {
    throw new Error(
      "未コミットの変更が残っています。先に変更をコミットまたは退避してから実行してください。\n" +
        dirtyPaths.join("\n"),
    );
  }
}

/**
 * HEAD がブランチにアタッチされていることを検証し、現在ブランチ名を返す
 */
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

/**
 * 現在のブランチ名を取得する（detached HEAD 等で取得できない場合は `null` を返す）
 */
export function readCurrentBranchOrNull(cwd: string): string | null {
  const proc = Bun.spawnSync(["git", "symbolic-ref", "--short", "-q", "HEAD"], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) return null;
  const branch = new TextDecoder().decode(proc.stdout).trim();
  return branch || null;
}

/**
 * ローカルリポジトリに同名タグが存在しないことを検証する
 */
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

/**
 * リモート `origin` に同名タグが存在しないことを検証する
 */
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

/**
 * 指定ファイルが Git 追跡対象かどうかを判定する
 */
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

/**
 * ステージング済みの指定ファイルを静かにアンステージする
 */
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

/**
 * 注釈付きタグ（`Release <tag>`）を作成する
 */
export function createAnnotatedTag(cwd: string, tag: string): void {
  runCmd(["git", "tag", "-a", tag, "-m", `Release ${tag}`], { cwd });
}

/**
 * 現在ブランチの `HEAD` のみを `origin` へ push する
 */
export function pushHead(cwd: string): void {
  runCmd(["git", "push", "origin", "HEAD"], { cwd });
}

/**
 * `HEAD` と指定タグを `git push --atomic` の単一コマンドで `origin` へ原子的に push する
 */
export function pushHeadAndTagAtomically(cwd: string, tag: string): void {
  runCmd(["git", "push", "--atomic", "origin", "HEAD", tag], { cwd });
}

/**
 * バージョン更新完了時の案内メッセージを `--tag`・`--no-push`・現在ブランチに応じて組み立てる
 */
export function formatBumpCompletionMessages(
  params: BumpCompletionParams,
): string[] {
  const tag = `v${params.nextVersion}`;
  const isPrime = params.branch === "prime";

  if (params.tagged) {
    if (!params.noPush) {
      return [
        `コミットと注釈付きタグ ${tag} を origin へ原子的に push しました。`,
        isPrime
          ? `完了！タグ ${tag} の公開ワークフロー（GitHub Actions）が開始されます。`
          : `完了！ブランチ ${params.branch} でタグ ${tag} を push しました。通常の統合 CI 運用では prime 反映時に ci-release が自動でタグ作成・公開するため、二重実行にご注意ください。`,
      ];
    }
    return [
      "--no-push 指定のため push をスキップしました。",
      isPrime
        ? `完了！ローカルにコミットと注釈付きタグ ${tag} を作成済みです。反映する場合は \`git push --atomic origin HEAD ${tag}\` を実行してください。`
        : `完了！ローカル（${params.branch}）にコミットと注釈付きタグ ${tag} を作成済みです。直接公開する場合は \`git push --atomic origin HEAD ${tag}\` を実行し、通常の統合 CI 運用ではタグを push せず PR を prime へマージして ci-release に任せてください。`,
    ];
  }

  if (!params.noPush) {
    return [
      "変更を origin へ push しました。",
      isPrime
        ? "完了！通常の統合 CI 運用では prime 反映時に ci-release が自動でタグ作成・公開するため、手動の `bun run release release` は不要です。統合 CI を導入していない場合のみ `bun run release release`（または `ank-release release`）を実行してください。"
        : "完了！PR を prime へマージすると、通常の統合 CI 運用では ci-release が自動でタグ作成・公開するため、手動の `bun run release release` は不要です。統合 CI を導入していない場合のみ、マージ後に `bun run release release`（または `ank-release release`）を実行してください。",
    ];
  }

  return [
    "--no-push 指定のため push をスキップしました。",
    isPrime
      ? "完了！push 後、通常の統合 CI 運用では ci-release が自動でタグ作成・公開するため、手動の `bun run release release` は不要です。統合 CI を導入していない場合のみ `bun run release release`（または `ank-release release`）を実行してください。"
      : `完了！ブランチ ${params.branch} を push して PR を prime へマージすると、通常の統合 CI 運用では ci-release が自動でタグ作成・公開するため、手動の \`bun run release release\` は不要です。統合 CI を導入していない場合のみ、マージ後に \`bun run release release\`（または \`ank-release release\`）を実行してください。`,
  ];
}
