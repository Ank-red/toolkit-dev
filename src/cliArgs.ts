/**
 * 全 CLI ツール共通の厳格な引数パーサ
 *
 * - 未知フラグを即エラーにする
 * - `--flag=value` 形式に対応する
 * - 値を取るフラグの直後が末尾または `-` 始まり（別フラグ）の場合は値欠落エラーにする
 * - オプションと位置引数の前後混在（例: `--dry-run pre`）を受理する
 */

/** CLI 引数パーサの仕様定義 */
export interface CliArgSpec {
  /** 値を取らない真偽値フラグ一覧（例: `["--dry-run", "--help", "-h"]`） */
  booleanFlags?: readonly string[];
  /** 単一値を取るフラグ一覧（例: `["--cwd", "--pre-tag"]`） */
  valueFlags?: readonly string[];
  /** 複数回指定可能な値を取るフラグ一覧（例: `["--ignore"]`） */
  multiValueFlags?: readonly string[];
}

/** パース済み CLI 引数 */
export interface ParsedCliArgs {
  /** 指定された真偽値フラグの集合 */
  flags: Set<string>;
  /** 単一値フラグのマップ */
  values: Map<string, string>;
  /** 複数値フラグのマップ */
  multiValues: Map<string, string[]>;
  /** フラグ以外の位置引数配列 */
  positionals: string[];
}

/**
 * `--` より前に `--help` / `-h` フラグが含まれているかを安全に判定する
 */
export function hasHelpFlag(
  argv: readonly string[],
  spec?: CliArgSpec,
): boolean {
  const allowed = spec
    ? new Set(
        (spec.booleanFlags ?? []).filter((f) => f === "--help" || f === "-h"),
      )
    : new Set(["--help", "-h"]);
  if (allowed.size === 0) return false;

  for (const token of argv) {
    if (token === "--") break;
    if (allowed.has(token)) return true;
  }
  return false;
}

interface CliFlagSets {
  booleanSet: ReadonlySet<string>;
  valueSet: ReadonlySet<string>;
  multiValueSet: ReadonlySet<string>;
}

function recordFlagValue(
  flagName: string,
  val: string,
  sets: CliFlagSets,
  out: Pick<ParsedCliArgs, "values" | "multiValues">,
): void {
  if (sets.valueSet.has(flagName)) {
    out.values.set(flagName, val);
    return;
  }
  const list = out.multiValues.get(flagName) ?? [];
  list.push(val);
  out.multiValues.set(flagName, list);
}

function applyInlineFlagToken(
  token: string,
  eqIdx: number,
  sets: CliFlagSets,
  out: Pick<ParsedCliArgs, "values" | "multiValues">,
): void {
  const flagName = token.slice(0, eqIdx);
  const flagVal = token.slice(eqIdx + 1);

  if (sets.booleanSet.has(flagName)) {
    throw new Error(`オプション ${flagName} は値を受け取りません: ${token}`);
  }
  if (!sets.valueSet.has(flagName) && !sets.multiValueSet.has(flagName)) {
    throw new Error(`未知のオプションです: ${flagName}`);
  }
  if (flagVal.length === 0) {
    throw new Error(`オプション ${flagName} の値が空です`);
  }
  recordFlagValue(flagName, flagVal, sets, out);
}

function findEarlyHelpFlag(
  argv: readonly string[],
  booleanSet: ReadonlySet<string>,
): string | null {
  for (const token of argv) {
    if (token === "--") break;
    if ((token === "--help" || token === "-h") && booleanSet.has(token)) {
      return token;
    }
  }
  return null;
}

/**
 * CLI 引数配列を厳格にパースする
 */
export function parseCliArgs(
  argv: readonly string[],
  spec: CliArgSpec,
): ParsedCliArgs {
  const sets: CliFlagSets = {
    booleanSet: new Set(spec.booleanFlags ?? []),
    valueSet: new Set(spec.valueFlags ?? []),
    multiValueSet: new Set(spec.multiValueFlags ?? []),
  };

  const flags = new Set<string>();
  const values = new Map<string, string>();
  const multiValues = new Map<string, string[]>();
  const positionals: string[] = [];

  // `--` より前に許可された `--help` / `-h` が含まれる場合は未知フラグ検査より先に短絡返却する
  const earlyHelp = findEarlyHelpFlag(argv, sets.booleanSet);
  if (earlyHelp) {
    flags.add(earlyHelp);
    return { flags, values, multiValues, positionals };
  }

  let afterDoubleDash = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;

    if (afterDoubleDash) {
      positionals.push(token);
      continue;
    }

    if (token === "--") {
      afterDoubleDash = true;
      continue;
    }

    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }

    const eqIdx = token.indexOf("=");
    if (eqIdx > 0) {
      applyInlineFlagToken(token, eqIdx, sets, { values, multiValues });
      continue;
    }

    if (sets.booleanSet.has(token)) {
      flags.add(token);
      continue;
    }

    if (sets.valueSet.has(token) || sets.multiValueSet.has(token)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error(`オプション ${token} に値が指定されていません`);
      }
      i++;
      recordFlagValue(token, next, sets, { values, multiValues });
      continue;
    }

    throw new Error(`未知のオプションです: ${token}`);
  }

  return { flags, values, multiValues, positionals };
}

/**
 * 0 以上の数値オプション文字列を厳格にパースする（`0` を有効値として扱う）
 */
export function parseNonNegativeNumberOption(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`オプション ${flagName} に有効な数値を指定してください`);
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(
      `オプション ${flagName} には 0 以上の数値を指定してください: ${raw}`,
    );
  }
  return num;
}

/**
 * 0 以上の整数オプション文字列を厳格にパースする（`0` を有効値として扱い、小数・負数・非数値は拒否する）
 */
export function parseNonNegativeIntegerOption(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `オプション ${flagName} には 0 以上の整数を指定してください: ${raw}`,
    );
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num)) {
    throw new Error(
      `オプション ${flagName} には安全な範囲の整数を指定してください: ${raw}`,
    );
  }
  return num;
}
