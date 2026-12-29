/**
 * バージョン管理ファイル（`package.json` / `src-tauri/tauri.conf.json` / `Cargo.toml` /
 * `Cargo.lock`）の検出・整合検証・置換
 *
 * インデント・改行コード・TOML 複数行文字列・コメントを壊さずにバージョンのみを安全に更新する。
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ReleaseConfig } from "./config.ts";

/** プロジェクト内で検出されたバージョン管理対象ファイル */
export interface DetectedVersionTargets {
  packageJsonPath: string | null;
  tauriConfPath: string | null;
  cargoTomlPath: string | null;
  cargoDir: string | null;
  crateName: string | null;
  isTauriProject: boolean;
}

type TomlMultilineDelim = '"""' | "'''" | null;

function isUnescapedTripleDoubleQuote(line: string, idx: number): boolean {
  if (!line.startsWith('"""', idx)) return false;
  let backslashes = 0;
  let k = idx - 1;
  while (k >= 0 && line[k] === "\\") {
    backslashes++;
    k--;
  }
  return backslashes % 2 === 0;
}

function skipSingleLineQuotedToml(
  line: string,
  quoteIdx: number,
  quote: '"' | "'",
): number {
  let i = quoteIdx + 1;
  while (i < line.length) {
    if (quote === '"' && line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line[i] === quote) {
      return i + 1;
    }
    i++;
  }
  return i;
}

function advanceTomlMultilineState(
  line: string,
  current: TomlMultilineDelim,
): TomlMultilineDelim {
  let state = current;
  let i = 0;

  while (i < line.length) {
    if (state === '"""') {
      if (isUnescapedTripleDoubleQuote(line, i)) {
        // 連続する 4〜5 個の `"` は末尾 3 個が閉じデリミタ
        let runEnd = i + 3;
        while (runEnd < line.length && line[runEnd] === '"') runEnd++;
        state = null;
        i = runEnd;
        continue;
      }
      i++;
      continue;
    }

    if (state === "'''") {
      if (line.startsWith("'''", i)) {
        let runEnd = i + 3;
        while (runEnd < line.length && line[runEnd] === "'") runEnd++;
        state = null;
        i = runEnd;
        continue;
      }
      i++;
      continue;
    }

    const ch = line[i];
    if (ch === "#") break;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      state = line.startsWith('"""', i) ? '"""' : "'''";
      i += 3;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipSingleLineQuotedToml(line, i, ch);
      continue;
    }
    i++;
  }

  return state;
}

function isTomlPackageSectionHeader(trimmed: string): boolean {
  return /^\[package\](?:\s*#.*)?$/.test(trimmed);
}

/** Cargo.toml の `[package]` セクションから指定キー（`name` / `version` / `license`）を読み取る */
export function readCargoPackageField(
  cargoTomlContent: string,
  field: "name" | "version" | "license",
): string | null {
  const lines = cargoTomlContent.split(/\r?\n/);
  let inPackageSection = false;
  let multilineState: TomlMultilineDelim = null;
  const pattern = new RegExp(`^${field}\\s*=\\s*(["'])([^"']+)\\1`);

  for (const line of lines) {
    const wasInMultiline = multilineState !== null;
    multilineState = advanceTomlMultilineState(line, multilineState);
    if (wasInMultiline) continue;

    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[")) {
      inPackageSection = isTomlPackageSectionHeader(trimmed);
      continue;
    }
    if (inPackageSection) {
      const m = pattern.exec(trimmed);
      if (m?.[2]) return m[2];
    }
  }
  return null;
}

/**
 * Cargo.toml の `[package]` セクション内 `version` 行を書き換えた文字列を返す
 *
 * 元のインデント・引用符（`"` / `'`）・末尾インラインコメントを保持し、 複数行文字列リテラル内の擬似セクション／擬似キーを誤置換しない。
 */
export function replaceCargoTomlVersion(
  cargoTomlContent: string,
  nextVersion: string,
): string {
  const lines = cargoTomlContent.split(/\r?\n/);
  let inPackageSection = false;
  let multilineState: TomlMultilineDelim = null;
  let replaced = false;
  const versionLineRe = /^(\s*version\s*=\s*)(["'])([^"']+)\2(.*)$/;

  const updatedLines = lines.map((line) => {
    const wasInMultiline = multilineState !== null;
    multilineState = advanceTomlMultilineState(line, multilineState);
    if (wasInMultiline) return line;

    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inPackageSection = isTomlPackageSectionHeader(trimmed);
      return line;
    }
    if (inPackageSection && !replaced && !trimmed.startsWith("#")) {
      const match = versionLineRe.exec(line);
      if (match) {
        replaced = true;
        return `${match[1]}${match[2]}${nextVersion}${match[2]}${match[4] ?? ""}`;
      }
    }
    return line;
  });

  if (!replaced) {
    throw new Error("Cargo.toml の [package] version 行が見つかりません");
  }
  const eol = cargoTomlContent.includes("\r\n") ? "\r\n" : "\n";
  return updatedLines.join(eol);
}

function findJsonStringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') {
      return i + 1;
    }
    i++;
  }
  throw new Error("JSON 文字列リテラルが閉じられていません");
}

function skipWhitespace(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i] ?? "")) {
    i++;
  }
  return i;
}

function tryReplaceTopLevelVersionProperty(
  jsonContent: string,
  keyStart: number,
  keyEnd: number,
  nextVersion: string,
): string | null {
  const colonIdx = skipWhitespace(jsonContent, keyEnd);
  if (jsonContent[colonIdx] !== ":") return null;
  const key = JSON.parse(jsonContent.slice(keyStart, keyEnd)) as string;
  if (key !== "version") return null;

  const valStart = skipWhitespace(jsonContent, colonIdx + 1);
  if (jsonContent[valStart] !== '"') {
    throw new Error(
      'JSON のトップレベル "version" は文字列である必要があります',
    );
  }
  const valEnd = findJsonStringEnd(jsonContent, valStart);
  return (
    jsonContent.slice(0, valStart) +
    JSON.stringify(nextVersion) +
    jsonContent.slice(valEnd)
  );
}

/** JSON テキスト内のトップレベル `"version"` 文字列値のみを、 既存のインデント・改行コード・配列フォーマットを崩さずに置換する */
export function replaceJsonTopLevelVersion(
  jsonContent: string,
  nextVersion: string,
): string {
  const parsed: unknown = JSON.parse(jsonContent);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("JSON のルートはオブジェクトである必要があります");
  }

  let depth = 0;
  let i = 0;
  while (i < jsonContent.length) {
    const ch = jsonContent[i];
    if (ch === "{" || ch === "[") {
      depth++;
      i++;
      continue;
    }
    if (ch === "}" || ch === "]") {
      depth--;
      i++;
      continue;
    }
    if (ch === '"') {
      const strEnd = findJsonStringEnd(jsonContent, i);
      if (depth === 1) {
        const replaced = tryReplaceTopLevelVersionProperty(
          jsonContent,
          i,
          strEnd,
          nextVersion,
        );
        if (replaced !== null) return replaced;
      }
      i = strEnd;
      continue;
    }
    i++;
  }

  throw new Error('JSON のトップレベル "version" フィールドが見つかりません');
}

/** 対象ディレクトリ内のバージョン管理ファイルを自動検出する */
export function detectVersionTargets(
  cwd: string,
  config?: ReleaseConfig,
): DetectedVersionTargets {
  const pkgCandidate = path.resolve(cwd, "package.json");
  const packageJsonPath = existsSync(pkgCandidate) ? pkgCandidate : null;

  const tauriConfCandidate = path.resolve(cwd, "src-tauri", "tauri.conf.json");
  const tauriConfPath = existsSync(tauriConfCandidate)
    ? tauriConfCandidate
    : null;

  const tauriCargoCandidate = path.resolve(cwd, "src-tauri", "Cargo.toml");
  const rootCargoCandidate = path.resolve(cwd, "Cargo.toml");

  let cargoTomlPath: string | null = null;
  let cargoDir: string | null = null;
  if (existsSync(tauriCargoCandidate)) {
    cargoTomlPath = tauriCargoCandidate;
    cargoDir = path.resolve(cwd, "src-tauri");
  } else if (existsSync(rootCargoCandidate)) {
    cargoTomlPath = rootCargoCandidate;
    cargoDir = path.resolve(cwd);
  }

  let crateName: string | null = config?.crateName ?? null;
  if (!crateName && cargoTomlPath) {
    crateName = readCargoPackageField(
      readFileSync(cargoTomlPath, "utf8"),
      "name",
    );
  }

  return {
    packageJsonPath,
    tauriConfPath,
    cargoTomlPath,
    cargoDir,
    crateName,
    isTauriProject: tauriConfPath !== null,
  };
}

/** 存在するすべてのバージョンファイル間でバージョン文字列が一致していることを検証する */
export function assertConsistentVersions(
  targets: DetectedVersionTargets,
): string {
  const entries: { label: string; version: string }[] = [];

  if (targets.packageJsonPath) {
    const pkg = JSON.parse(readFileSync(targets.packageJsonPath, "utf8")) as {
      version?: unknown;
    };
    if (typeof pkg.version !== "string" || !pkg.version.trim()) {
      throw new Error("package.json の version フィールドが不正です");
    }
    entries.push({ label: "package.json", version: pkg.version.trim() });
  }

  if (targets.tauriConfPath) {
    const conf = JSON.parse(readFileSync(targets.tauriConfPath, "utf8")) as {
      version?: unknown;
    };
    if (typeof conf.version !== "string" || !conf.version.trim()) {
      throw new Error(
        "src-tauri/tauri.conf.json の version フィールドが不正です",
      );
    }
    entries.push({
      label: "src-tauri/tauri.conf.json",
      version: conf.version.trim(),
    });
  }

  if (targets.cargoTomlPath) {
    const version = readCargoPackageField(
      readFileSync(targets.cargoTomlPath, "utf8"),
      "version",
    );
    if (!version) {
      throw new Error("Cargo.toml の [package] version が見つかりません");
    }
    entries.push({
      label: targets.isTauriProject ? "src-tauri/Cargo.toml" : "Cargo.toml",
      version: version.trim(),
    });
  }

  if (entries.length === 0) {
    throw new Error(
      "現在のバージョン定義が見つかりません（package.json または Cargo.toml が必要です）",
    );
  }

  const expected = entries[0] as { label: string; version: string };
  const mismatched = entries.filter((e) => e.version !== expected.version);
  if (mismatched.length > 0) {
    const detail = entries.map((e) => `${e.label}=${e.version}`).join(", ");
    throw new Error(
      `バージョンファイル間でバージョンが一致しません（${detail}）。先にバージョンを同期してからリリースしてください。`,
    );
  }

  return expected.version;
}

/** 検出済みターゲットから現在の基準バージョンを読み取る（`package.json` 優先、無ければ `Cargo.toml`） */
export function readCurrentVersion(targets: DetectedVersionTargets): string {
  if (targets.packageJsonPath) {
    const pkg = JSON.parse(readFileSync(targets.packageJsonPath, "utf8")) as {
      version?: string;
    };
    if (typeof pkg.version === "string" && pkg.version.trim()) {
      return pkg.version.trim();
    }
  }
  if (targets.cargoTomlPath) {
    const version = readCargoPackageField(
      readFileSync(targets.cargoTomlPath, "utf8"),
      "version",
    );
    if (version) return version;
  }
  throw new Error(
    "現在のバージョン定義が見つかりません（package.json または Cargo.toml が必要です）",
  );
}

/**
 * Cargo.lock の場所を解決する（`cargoDir/Cargo.lock` 優先、無ければ Cargo Workspace ルート
 * `cwd/Cargo.lock` へフォールバック）
 */
export function resolveCargoLockPath(
  cwd: string,
  cargoDir: string | null,
): string | null {
  if (cargoDir) {
    const directLock = path.resolve(cargoDir, "Cargo.lock");
    if (existsSync(directLock)) return directLock;
  }
  const rootLock = path.resolve(cwd, "Cargo.lock");
  if (existsSync(rootLock)) return rootLock;
  return null;
}

const PKG_DEP_SECTIONS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

const CARGO_DEP_SECTIONS = [
  "dependencies",
  "dev-dependencies",
  "build-dependencies",
] as const;

function collectCargoTablePrimeDeps(
  relLabel: string,
  sectionLabel: string,
  table: unknown,
  out: string[],
): void {
  if (!table || typeof table !== "object" || Array.isArray(table)) return;
  for (const [depName, spec] of Object.entries(
    table as Record<string, unknown>,
  )) {
    if (
      spec &&
      typeof spec === "object" &&
      !Array.isArray(spec) &&
      (spec as Record<string, unknown>)["branch"] === "prime"
    ) {
      out.push(`${relLabel}#${sectionLabel}.${depName} (branch = "prime")`);
    }
  }
}

function collectCargoManifestPrimeDeps(
  cargoPath: string,
  relLabel: string,
  out: string[],
): void {
  if (!existsSync(cargoPath)) return;
  const parsed = Bun.TOML.parse(readFileSync(cargoPath, "utf8")) as Record<
    string,
    unknown
  >;
  for (const sec of CARGO_DEP_SECTIONS) {
    collectCargoTablePrimeDeps(relLabel, sec, parsed[sec], out);
  }
  const ws = parsed["workspace"];
  if (ws && typeof ws === "object" && !Array.isArray(ws)) {
    collectCargoTablePrimeDeps(
      relLabel,
      "workspace.dependencies",
      (ws as Record<string, unknown>)["dependencies"],
      out,
    );
  }
  const targets = parsed["target"];
  if (targets && typeof targets === "object" && !Array.isArray(targets)) {
    for (const [cfg, cfgBody] of Object.entries(
      targets as Record<string, unknown>,
    )) {
      if (!cfgBody || typeof cfgBody !== "object" || Array.isArray(cfgBody)) {
        continue;
      }
      for (const sec of CARGO_DEP_SECTIONS) {
        collectCargoTablePrimeDeps(
          relLabel,
          `target.${cfg}.${sec}`,
          (cfgBody as Record<string, unknown>)[sec],
          out,
        );
      }
    }
  }
}

/**
 * `package.json` および `Cargo.toml`（ルート / `src-tauri/`）内に残っている `#prime`（`branch =
 * "prime"`）内部依存の一覧を検出する
 */
export function findPrimeBranchDependencies(cwd: string): string[] {
  const rootDir = path.resolve(cwd);
  const found: string[] = [];

  const pkgPath = path.join(rootDir, "package.json");
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<
      string,
      unknown
    >;
    for (const sec of PKG_DEP_SECTIONS) {
      const bag = pkg[sec];
      if (!bag || typeof bag !== "object" || Array.isArray(bag)) continue;
      for (const [depName, spec] of Object.entries(
        bag as Record<string, unknown>,
      )) {
        if (typeof spec === "string" && /#prime(?:$|[\s"])/.test(spec.trim())) {
          found.push(`package.json#${sec}.${depName} (${spec.trim()})`);
        }
      }
    }
  }

  collectCargoManifestPrimeDeps(
    path.join(rootDir, "Cargo.toml"),
    "Cargo.toml",
    found,
  );
  collectCargoManifestPrimeDeps(
    path.join(rootDir, "src-tauri", "Cargo.toml"),
    "src-tauri/Cargo.toml",
    found,
  );

  return found;
}

/** 安定版リリースまたは `lts/v*` ブランチ向けに `#prime` ブランチ追従依存が残留していないことを検証する */
export function assertNoPrimeBranchDependencies(cwd: string): void {
  const primeDeps = findPrimeBranchDependencies(cwd);
  if (primeDeps.length > 0) {
    throw new Error(
      `安定版または LTS では #prime ブランチ追従依存を残せません（SemVer 範囲または固定タグへ更新してください）:\n${primeDeps.map((d) => `  - ${d}`).join("\n")}`,
    );
  }
}
