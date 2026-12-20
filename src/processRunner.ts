/**
 * 外部プロセス実行・レジストリ HTTP 照会の共通ラッパ
 *
 * CI リリース処理等で差し替え可能な DI インターフェースを提供する。
 */

/** 外部コマンド実行結果 */
export interface CommandResult {
  /** プロセス終了コード */
  exitCode: number;
  /** 標準出力テキスト */
  stdout: string;
  /** 標準エラー出力テキスト */
  stderr: string;
}

/** 外部コマンド実行オプション */
export interface CommandRunOptions {
  /** 実行時カレントディレクトリ */
  cwd: string;
  /** 実行時環境変数マップ */
  env?: Record<string, string | undefined>;
}

/** 外部コマンド実行インターフェース（テスト DI 用） */
export type CommandRunner = (
  cmd: string[],
  options: CommandRunOptions,
) => CommandResult;

/** 外部レジストリ HTTP 応答の最小インターフェース */
export interface RegistryHttpResponse {
  /** HTTP ステータスコード */
  status: number;
  /** レスポンスボディを JSON として読み取る関数 */
  json(): Promise<unknown>;
}

/** 外部レジストリ照会インターフェース（テスト DI 用） */
export type RegistryFetcher = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<RegistryHttpResponse>;

/** 既定のタイムアウト時間（ミリ秒） */
const DEFAULT_REGISTRY_TIMEOUT_MS = 15_000;

/**
 * Bun.spawnSync を用いた既定の外部コマンド実行関数
 */
export function defaultRunCommand(
  cmd: string[],
  options: CommandRunOptions,
): CommandResult {
  const proc = Bun.spawnSync(cmd, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode ?? 1,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

/**
 * タイムアウト付き `fetch` を用いた既定のレジストリ照会関数
 */
export async function defaultFetchRegistry(
  url: string,
  init?: { headers?: Record<string, string> },
): Promise<RegistryHttpResponse> {
  const response = await fetch(url, {
    headers: init?.headers,
    signal: AbortSignal.timeout(DEFAULT_REGISTRY_TIMEOUT_MS),
  });
  return {
    status: response.status,
    json: () => response.json(),
  };
}

/**
 * 外部コマンドを実行し、終了コードが非ゼロの場合は詳細付き例外を送出する
 */
export function runCheckedCommand(
  runner: CommandRunner,
  cmd: string[],
  options: CommandRunOptions,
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
