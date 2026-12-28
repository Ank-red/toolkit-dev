/**
 * 設定ファイル・マニフェスト自動ソートエンジン (`@ankred/toolkit-dev/configSort`)
 *
 * `bun fmt`（`package.json` 自動ソート・import 整列）と競合せず協調動作する、
 * `Cargo.toml`・`tsconfig.json`・`knip.json` の決定論的キー／配列整列を提供する。
 *
 * 安全不変条件:
 *
 * - `Cargo.toml`: `[dependencies]` / `[dev-dependencies]` /
 *   `[build-dependencies]` / `[workspace.dependencies]` /
 *   `[target.*.dependencies]` / `[features]` / `[lints.*]` のみ整列し、
 *   複数行インラインテーブルや直前の説明コメント行をエントリと一体で保持する。
 * - `tsconfig.json` / `knip.json`: キー順序と glob 配列順序（否定 `!` パターンは末尾維持）を
 *   構造比較で判定し、整列済みの場合は `bun fmt` の改行幅整形をそのまま維持する。
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FORBIDDEN_OBJECT_KEYS, isSafePlainRecord } from "./security.ts";

/** リポジトリ設定ファイル自動ソートの実行オプション */
export interface SortRepositoryConfigsOptions {
  /** 対象リポジトリのルートディレクトリ（既定: カレント） */
  readonly dir?: string;
  /** ファイルを書き換えず未整列ファイルの検出のみ行うか（既定: `false`） */
  readonly check?: boolean;
}

/** リポジトリ設定ファイル自動ソートの実行結果 */
export interface SortRepositoryConfigsResult {
  /** 走査した設定ファイル数 */
  readonly scannedFiles: number;
  /** 更新された（`check: true` 時は未整列だった）相対ファイルパス一覧 */
  readonly changedFiles: string[];
}

type TomlSectionSortKind = "deps" | "features" | "lints";

interface TomlEntryBlock {
  readonly key: string;
  readonly rawValue: string;
  readonly lines: readonly string[];
  readonly originalIndex: number;
}

const TSCONFIG_TOP_KEY_ORDER: readonly string[] = [
  "$schema",
  "extends",
  "compilerOptions",
  "files",
  "include",
  "exclude",
  "references",
];

const KNIP_TOP_KEY_ORDER: readonly string[] = [
  "$schema",
  "workspaces",
  "entry",
  "project",
  "paths",
  "ignore",
  "ignoreDependencies",
  "ignoreBinaries",
  "ignoreExportsUsedInFile",
  "compilers",
];

const KNIP_SORTABLE_ARRAY_KEYS: ReadonlySet<string> = new Set([
  "entry",
  "project",
  "ignore",
  "ignoreDependencies",
  "ignoreBinaries",
]);

const CLIPPY_LINT_GROUPS: ReadonlySet<string> = new Set([
  "all",
  "cargo",
  "complexity",
  "correctness",
  "nursery",
  "pedantic",
  "perf",
  "restriction",
  "style",
  "suspicious",
]);

/** ASCII コードポイント順で文字列を決定論的に比較する */
export function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareGlobPatterns(a: string, b: string): number {
  const aNeg = a.startsWith("!") ? 1 : 0;
  const bNeg = b.startsWith("!") ? 1 : 0;
  if (aNeg !== bNeg) return aNeg - bNeg;
  return compareAscii(a, b);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function dedupeAndSortGlobArray(items: readonly string[]): string[] {
  return [...new Set(items)].sort(compareGlobPatterns);
}

function orderObjectKeys(
  obj: Record<string, unknown>,
  preferredOrder: readonly string[],
): string[] {
  const rank = new Map(preferredOrder.map((k, idx) => [k, idx]));
  return Object.keys(obj).sort((a, b) => {
    const rA = rank.get(a);
    const rB = rank.get(b);
    if (rA !== undefined && rB !== undefined) return rA - rB;
    if (rA !== undefined) return -1;
    if (rB !== undefined) return 1;
    return compareAscii(a, b);
  });
}

function isJsonOrderEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => isJsonOrderEqual(item, b[idx]));
  }
  if (isSafePlainRecord(a) && isSafePlainRecord(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i += 1) {
      const kA = keysA[i];
      const kB = keysB[i];
      if (kA === undefined || kA !== kB) return false;
      if (!isJsonOrderEqual(a[kA], b[kA])) return false;
    }
    return true;
  }
  return false;
}

/** `tsconfig.json` オブジェクトのキー順序と `include` / `exclude` / `types` 配列を正規化する */
export function normalizeTsconfigObject(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of orderObjectKeys(raw, TSCONFIG_TOP_KEY_ORDER)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    const value = raw[key];
    if (key === "compilerOptions" && isSafePlainRecord(value)) {
      const sortedCompiler: Record<string, unknown> = {};
      for (const optKey of Object.keys(value).sort(compareAscii)) {
        if (FORBIDDEN_OBJECT_KEYS.has(optKey)) continue;
        const optVal = value[optKey];
        sortedCompiler[optKey] =
          optKey === "types" && isStringArray(optVal)
            ? [...new Set(optVal)].sort(compareAscii)
            : optVal;
      }
      out[key] = sortedCompiler;
      continue;
    }
    if (
      (key === "include" || key === "exclude" || key === "files") &&
      isStringArray(value)
    ) {
      out[key] = dedupeAndSortGlobArray(value);
      continue;
    }
    out[key] = value;
  }
  return out;
}

function normalizeKnipWorkspaceObject(
  ws: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(ws).sort(compareAscii)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    const val = ws[key];
    out[key] =
      KNIP_SORTABLE_ARRAY_KEYS.has(key) && isStringArray(val)
        ? dedupeAndSortGlobArray(val)
        : val;
  }
  return out;
}

/** `knip.json` オブジェクトのキー順序と各種 glob / 依存名配列を正規化する */
export function normalizeKnipObject(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of orderObjectKeys(raw, KNIP_TOP_KEY_ORDER)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    const value = raw[key];
    if (KNIP_SORTABLE_ARRAY_KEYS.has(key) && isStringArray(value)) {
      out[key] = dedupeAndSortGlobArray(value);
      continue;
    }
    if (key === "workspaces" && isSafePlainRecord(value)) {
      const sortedWs: Record<string, unknown> = {};
      for (const wsKey of Object.keys(value).sort(compareAscii)) {
        if (FORBIDDEN_OBJECT_KEYS.has(wsKey)) continue;
        const wsVal = value[wsKey];
        sortedWs[wsKey] = isSafePlainRecord(wsVal)
          ? normalizeKnipWorkspaceObject(wsVal)
          : wsVal;
      }
      out[key] = sortedWs;
      continue;
    }
    if (key === "ignoreExportsUsedInFile" && isSafePlainRecord(value)) {
      const sortedFlags: Record<string, unknown> = {};
      for (const flagKey of Object.keys(value).sort(compareAscii)) {
        if (FORBIDDEN_OBJECT_KEYS.has(flagKey)) continue;
        sortedFlags[flagKey] = value[flagKey];
      }
      out[key] = sortedFlags;
      continue;
    }
    out[key] = value;
  }
  return out;
}

function stripJsonComments(text: string): string {
  const out: string[] = [];
  let i = 0;
  let inString = false;

  while (i < text.length) {
    const ch = text[i] ?? "";
    if (inString) {
      out.push(ch);
      if (ch === "\\" && i + 1 < text.length) {
        out.push(text[i + 1] ?? "");
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out.push(ch);
      i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl < 0 ? text.length : nl;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const closeIdx = text.indexOf("*/", i + 2);
      i = closeIdx < 0 ? text.length : closeIdx + 2;
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return out.join("");
}

function stripJsonTrailingCommas(text: string): string {
  const out: string[] = [];
  let i = 0;
  let inString = false;

  while (i < text.length) {
    const ch = text[i] ?? "";
    if (inString) {
      out.push(ch);
      if (ch === "\\" && i + 1 < text.length) {
        out.push(text[i + 1] ?? "");
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out.push(ch);
      i += 1;
      continue;
    }

    if (ch === ",") {
      let look = i + 1;
      while (look < text.length && /\s/.test(text[look] ?? "")) {
        look += 1;
      }
      const next = text[look];
      if (next === "}" || next === "]") {
        i += 1;
        continue;
      }
    }

    out.push(ch);
    i += 1;
  }

  return out.join("");
}

/** JSONC 文字列から文字列リテラル外のコメント（`//`, `/* ... *\/`）と末尾カンマを安全に除去する */
export function stripJsonCommentsAndTrailingCommas(text: string): string {
  return stripJsonTrailingCommas(stripJsonComments(text));
}

function sortJsonTextWithNormalizer(
  content: string,
  normalizer: (raw: Record<string, unknown>) => Record<string, unknown>,
): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(content));
  } catch {
    return content;
  }
  if (!isSafePlainRecord(parsed)) return content;
  const normalized = normalizer(parsed);
  if (isJsonOrderEqual(parsed, normalized)) {
    return content;
  }
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

/** `tsconfig.json` 文字列を整列する（すでに整列済みの場合は元の文字列をそのまま返す） */
export function sortTsconfigJsonContent(content: string): string {
  return sortJsonTextWithNormalizer(content, normalizeTsconfigObject);
}

/** `knip.json` 文字列を整列する（すでに整列済みの場合は元の文字列をそのまま返す） */
export function sortKnipJsonContent(content: string): string {
  return sortJsonTextWithNormalizer(content, normalizeKnipObject);
}

function stripTomlLineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#") return line.slice(0, i);
  }
  return line;
}

function classifyTomlSectionHeader(rawLine: string): {
  isHeader: boolean;
  sortKind: TomlSectionSortKind | null;
} {
  const clean = stripTomlLineComment(rawLine).trim();
  if (!clean.startsWith("[") || !clean.endsWith("]")) {
    return { isHeader: false, sortKind: null };
  }
  if (
    clean === "[dependencies]" ||
    clean === "[dev-dependencies]" ||
    clean === "[build-dependencies]" ||
    clean === "[workspace.dependencies]" ||
    /^\[target\..+\.(?:dependencies|dev-dependencies|build-dependencies)\]$/.test(
      clean,
    )
  ) {
    return { isHeader: true, sortKind: "deps" };
  }
  if (clean === "[features]") {
    return { isHeader: true, sortKind: "features" };
  }
  if (
    clean === "[lints.rust]" ||
    clean === "[lints.clippy]" ||
    clean === "[workspace.lints.rust]" ||
    clean === "[workspace.lints.clippy]"
  ) {
    return { isHeader: true, sortKind: "lints" };
  }
  return { isHeader: true, sortKind: null };
}

interface TomlValueScanState {
  bracketDepth: number;
  multilineQuote: '"""' | "'''" | null;
}

function updateTomlScanState(line: string, state: TomlValueScanState): void {
  let i = 0;
  let singleQuote: '"' | "'" | null = null;

  while (i < line.length) {
    if (state.multilineQuote) {
      if (state.multilineQuote === '"""' && line[i] === "\\") {
        i += 2;
        continue;
      }
      if (line.startsWith(state.multilineQuote, i)) {
        state.multilineQuote = null;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    if (singleQuote) {
      if (singleQuote === '"' && line[i] === "\\") {
        i += 2;
        continue;
      }
      if (line[i] === singleQuote) singleQuote = null;
      i += 1;
      continue;
    }
    if (line.startsWith('"""', i)) {
      state.multilineQuote = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      state.multilineQuote = "'''";
      i += 3;
      continue;
    }
    const ch = line[i];
    if (ch === '"' || ch === "'") {
      singleQuote = ch;
    } else if (ch === "#") {
      return;
    } else if (ch === "[" || ch === "{") {
      state.bracketDepth += 1;
    } else if ((ch === "]" || ch === "}") && state.bracketDepth > 0) {
      state.bracketDepth -= 1;
    }
    i += 1;
  }
}

function extractTomlEntryKeyAndRhs(
  line: string,
): { key: string; rhs: string } | null {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#") return null;
    if (ch === "=") {
      const rawKey = line.slice(0, i).trim();
      if (!rawKey) return null;
      const unquoted =
        (rawKey.startsWith('"') && rawKey.endsWith('"')) ||
        (rawKey.startsWith("'") && rawKey.endsWith("'"))
          ? rawKey.slice(1, -1)
          : rawKey;
      return { key: unquoted, rhs: line.slice(i + 1) };
    }
  }
  return null;
}

function resolveLintTier(key: string, rawValue: string): number {
  const cleanVal = stripTomlLineComment(rawValue);
  if (CLIPPY_LINT_GROUPS.has(key) || /\bpriority\s*=/.test(cleanVal)) {
    return 0;
  }
  if (/["'](?:forbid|deny)["']/.test(cleanVal)) {
    return 1;
  }
  if (/["']warn["']/.test(cleanVal)) {
    return 2;
  }
  if (/["']allow["']/.test(cleanVal)) {
    return 3;
  }
  return 2;
}

function compareTomlEntries(
  a: TomlEntryBlock,
  b: TomlEntryBlock,
  kind: TomlSectionSortKind,
): number {
  if (kind === "features") {
    const aDef = a.key === "default" ? 0 : 1;
    const bDef = b.key === "default" ? 0 : 1;
    if (aDef !== bDef) return aDef - bDef;
  } else if (kind === "lints") {
    const tierDiff =
      resolveLintTier(a.key, a.rawValue) - resolveLintTier(b.key, b.rawValue);
    if (tierDiff !== 0) return tierDiff;
  }

  const lowerCmp = compareAscii(a.key.toLowerCase(), b.key.toLowerCase());
  if (lowerCmp !== 0) return lowerCmp;
  const exactCmp = compareAscii(a.key, b.key);
  return exactCmp !== 0 ? exactCmp : a.originalIndex - b.originalIndex;
}

function sortTomlSectionLines(
  bodyLines: readonly string[],
  kind: TomlSectionSortKind,
): readonly string[] {
  let endNonEmpty = bodyLines.length;
  while (endNonEmpty > 0 && (bodyLines[endNonEmpty - 1]?.trim() ?? "") === "") {
    endNonEmpty -= 1;
  }
  const activeLines = bodyLines.slice(0, endNonEmpty);
  const trailingBlankLines = bodyLines.slice(endNonEmpty);

  const entries: TomlEntryBlock[] = [];
  let pendingTrivia: string[] = [];
  let i = 0;

  while (i < activeLines.length) {
    const line = activeLines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      pendingTrivia.push(line);
      i += 1;
      continue;
    }

    const parsed = extractTomlEntryKeyAndRhs(line);
    if (!parsed) {
      return bodyLines;
    }

    const state: TomlValueScanState = { bracketDepth: 0, multilineQuote: null };
    updateTomlScanState(parsed.rhs, state);
    const entryLines = [...pendingTrivia, line];
    const valueLines = [parsed.rhs];
    pendingTrivia = [];
    i += 1;

    while (
      i < activeLines.length &&
      (state.bracketDepth > 0 || state.multilineQuote !== null)
    ) {
      const contLine = activeLines[i] ?? "";
      entryLines.push(contLine);
      valueLines.push(contLine);
      updateTomlScanState(contLine, state);
      i += 1;
    }

    entries.push({
      key: parsed.key,
      rawValue: valueLines.join("\n"),
      lines: entryLines,
      originalIndex: entries.length,
    });
  }

  if (entries.length <= 1) return bodyLines;

  const sorted = [...entries].sort((a, b) => compareTomlEntries(a, b, kind));
  const alreadySorted = sorted.every(
    (entry, idx) => entry.originalIndex === idx,
  );
  if (alreadySorted) return bodyLines;

  const rebuilt: string[] = [];
  for (const entry of sorted) {
    rebuilt.push(...entry.lines);
  }
  rebuilt.push(...pendingTrivia, ...trailingBlankLines);
  return rebuilt;
}

/** `Cargo.toml` の依存関係・フィーチャ・Lint セクション内キーを決定論的に自動ソートする */
export function sortCargoTomlContent(content: string): string {
  const hasCrlf = content.includes("\r\n");
  const normalized = hasCrlf ? content.replace(/\r\n/g, "\n") : content;
  const lines = normalized.split("\n");

  const outLines: string[] = [];
  let currentSortKind: TomlSectionSortKind | null = null;
  let sectionBody: string[] = [];
  const scanState: TomlValueScanState = {
    bracketDepth: 0,
    multilineQuote: null,
  };

  const flushSection = (): void => {
    if (sectionBody.length === 0) return;
    const processed =
      currentSortKind !== null
        ? sortTomlSectionLines(sectionBody, currentSortKind)
        : sectionBody;
    outLines.push(...processed);
    sectionBody = [];
  };

  for (const line of lines) {
    const atTopLevel =
      scanState.bracketDepth === 0 && scanState.multilineQuote === null;
    if (atTopLevel) {
      const header = classifyTomlSectionHeader(line);
      if (header.isHeader) {
        flushSection();
        outLines.push(line);
        currentSortKind = header.sortKind;
        continue;
      }
    }
    sectionBody.push(line);
    updateTomlScanState(line, scanState);
  }
  flushSection();

  const joined = outLines.join("\n");
  if (joined === normalized) return content;
  return hasCrlf ? joined.replace(/\n/g, "\r\n") : joined;
}

/**
 * リポジトリ内の対象設定ファイル（`Cargo.toml` / `src-tauri/Cargo.toml` / `tsconfig.json` /
 * `knip.json`）を整列または検査する
 */
export function sortRepositoryConfigs(
  options: SortRepositoryConfigsOptions = {},
): SortRepositoryConfigsResult {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const checkOnly = options.check === true;

  const candidates: Array<{
    relPath: string;
    sorter: (raw: string) => string;
  }> = [
    { relPath: "Cargo.toml", sorter: sortCargoTomlContent },
    { relPath: "src-tauri/Cargo.toml", sorter: sortCargoTomlContent },
    { relPath: "tsconfig.json", sorter: sortTsconfigJsonContent },
    { relPath: "knip.json", sorter: sortKnipJsonContent },
  ];

  let scannedFiles = 0;
  const changedFiles: string[] = [];

  for (const item of candidates) {
    const abs = path.join(rootDir, item.relPath);
    if (!existsSync(abs)) continue;
    scannedFiles += 1;
    const original = readFileSync(abs, "utf8");
    const sorted = item.sorter(original);
    if (sorted !== original) {
      changedFiles.push(item.relPath);
      if (!checkOnly) {
        writeFileSync(abs, sorted, "utf8");
      }
    }
  }

  return { scannedFiles, changedFiles };
}
