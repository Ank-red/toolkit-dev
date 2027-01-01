/**
 * Svelte 5 コンポーネント向け 2 段階 Linter エンジン (`src/svelteLint.ts`)
 *
 * 1. `<script lang="ts">` / `<script module lang="ts">` 抽出 Type-Aware `bun lint`
 *    検査: 行・列番号を元の `.svelte` と 1:1 保持したままスクリプトブロックを抽出し、 Svelte 5 Runes
 *    アンビエント型とテンプレート参照識別子補完を付与して `bun lint --type-aware` を実行する。 違反出力の一時ファイルパスは元の
 *    `.svelte` 相対パスへ正確に逆変換する。
 * 2. `eslint-plugin-svelte` + `svelte-eslint-parser` による Svelte 5 テンプレート＆Runes AST
 *    検査: `eslint` 本体を必要とせず、Bun 1.5 `bun lint` の Flat Config 実行基盤から直接検査する。
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import type { LintConfig } from "./config.ts";
import {
  buildBunLintConfig,
  resolveBunLintIgnorePatterns,
} from "./lintConfig.ts";
import type { CommandRunner } from "./processRunner.ts";
import { toPosixPath, walkRepositoryFiles } from "./repoFs.ts";

/** `.svelte` 抽出 Type-Aware Lint 用に注入する Svelte 5 Runes・コンポーネントアンビエント型宣言 */
export const SVELTE_LINT_AMBIENT_DTS = `declare function $state<T>(initial: T): T;
declare function $state<T>(): T | undefined;
declare namespace $state {
  function raw<T>(initial: T): T;
  function raw<T>(): T | undefined;
  function snapshot<T>(state: T): T;
  function eager<T>(value: T): T;
}
declare function $bindable<T>(fallback?: T): T;
declare function $derived<T>(expression: T): T;
declare namespace $derived {
  function by<T>(fn: () => T): T;
}
declare function $effect(fn: () => void | (() => void)): void;
declare namespace $effect {
  function pre(fn: () => void | (() => void)): void;
  function tracking(): boolean;
  function root(fn: () => void | (() => void)): () => void;
  function pending(): number;
}
declare function $props<T = Record<string, unknown>>(): T;
declare namespace $props {
  function id(): string;
}
declare function $inspect<T extends unknown[]>(
  ...values: T
): { with: (fn: (type: "init" | "update", ...values: T) => void) => void };
declare namespace $inspect {
  function trace(label?: string): void;
}
declare function $host<El extends HTMLElement = HTMLElement>(): El;

declare module "*.svelte" {
  const component: unknown;
  export default component;
}
`;

/** 1 つの `.svelte` ファイルからのスクリプト抽出結果 */
export interface ExtractedSvelteScript {
  /** 行・列位置を元ファイルと一致させた TypeScript コード（スクリプトが無い場合は `null`） */
  readonly code: string | null;
  /** 抽出された `<script>` ブロック数 */
  readonly scriptCount: number;
  /** テンプレート部での参照により末尾補完された識別子一覧 */
  readonly referencedTemplateIdentifiers: string[];
}

/** `extractSvelteTypeScriptForLint` のオプション */
export interface ExtractSvelteScriptOptions {
  /** 元の `.svelte` ファイルの絶対ディレクトリ（相対 import 書き換え元） */
  readonly sourceFileDir?: string;
  /** 抽出 `.ts` ファイルの出力先絶対ディレクトリ（相対 import 書き換え先） */
  readonly targetFileDir?: string;
}

interface ScriptBlockSpan {
  readonly openStart: number;
  readonly bodyStart: number;
  readonly bodyEnd: number;
  readonly closeEnd: number;
  readonly attrs: string;
}

function isTagBoundary(ch: string | undefined): boolean {
  return ch === undefined || ch === ">" || ch === "/" || /\s/.test(ch);
}

function findOpeningTagEnd(source: string, fromIdx: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = fromIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") return i;
  }
  return -1;
}

function skipSingleLineQuoted(
  source: string,
  idx: number,
  quote: '"' | "'",
): number {
  let i = idx + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === quote || source[i] === "\n") return i + 1;
    i += 1;
  }
  return source.length;
}

function skipTemplateExpression(source: string, startIdx: number): number {
  let i = startIdx;
  let depth = 1;
  while (i < source.length && depth > 0) {
    const jumped = skipScriptStringOrComment(source, i);
    if (jumped !== null) {
      i = jumped;
      continue;
    }
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") depth -= 1;
    i += 1;
  }
  return i;
}

function skipTemplateLiteral(source: string, idx: number): number {
  let i = idx + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === "`") return i + 1;
    if (source[i] === "$" && source[i + 1] === "{") {
      i = skipTemplateExpression(source, i + 2);
      continue;
    }
    i += 1;
  }
  return source.length;
}

function skipScriptStringOrComment(source: string, idx: number): number | null {
  const ch = source[idx];
  if (ch === '"' || ch === "'") {
    return skipSingleLineQuoted(source, idx, ch);
  }
  if (ch === "`") {
    return skipTemplateLiteral(source, idx);
  }
  if (ch === "/" && source[idx + 1] === "/") {
    const nl = source.indexOf("\n", idx + 2);
    return nl < 0 ? source.length : nl + 1;
  }
  if (ch === "/" && source[idx + 1] === "*") {
    const end = source.indexOf("*/", idx + 2);
    return end < 0 ? source.length : end + 2;
  }
  return null;
}

function findClosingScriptTag(
  source: string,
  bodyStart: number,
): { bodyEnd: number; closeEnd: number } | null {
  let i = bodyStart;
  while (i < source.length) {
    const jumped = skipScriptStringOrComment(source, i);
    if (jumped !== null) {
      i = jumped;
      continue;
    }
    if (
      source[i] === "<" &&
      source.slice(i, i + 8).toLowerCase() === "</script" &&
      isTagBoundary(source[i + 8])
    ) {
      const gt = source.indexOf(">", i + 8);
      if (gt < 0) return null;
      return { bodyEnd: i, closeEnd: gt + 1 };
    }
    i += 1;
  }
  return null;
}

function scanSvelteScriptSpans(normalized: string): {
  scripts: ScriptBlockSpan[];
  templateText: string;
} {
  const scripts: ScriptBlockSpan[] = [];
  const templateChunks: string[] = [];
  let cursor = 0;
  let lastTemplateStart = 0;

  while (cursor < normalized.length) {
    const lt = normalized.indexOf("<", cursor);
    if (lt < 0) break;

    if (normalized.startsWith("<!--", lt)) {
      templateChunks.push(normalized.slice(lastTemplateStart, lt));
      const end = normalized.indexOf("-->", lt + 4);
      cursor = end < 0 ? normalized.length : end + 3;
      lastTemplateStart = cursor;
      continue;
    }

    if (
      normalized.slice(lt, lt + 6).toLowerCase() === "<style" &&
      isTagBoundary(normalized[lt + 6])
    ) {
      const openEnd = findOpeningTagEnd(normalized, lt + 6);
      if (openEnd < 0) break;
      templateChunks.push(normalized.slice(lastTemplateStart, lt));
      if (normalized[openEnd - 1] === "/") {
        cursor = openEnd + 1;
      } else {
        const closeRe = /<\/style\s*>/gi;
        closeRe.lastIndex = openEnd + 1;
        const closeMatch = closeRe.exec(normalized);
        cursor = closeMatch
          ? closeMatch.index + closeMatch[0].length
          : normalized.length;
      }
      lastTemplateStart = cursor;
      continue;
    }

    if (
      normalized.slice(lt, lt + 7).toLowerCase() === "<script" &&
      isTagBoundary(normalized[lt + 7])
    ) {
      const openEnd = findOpeningTagEnd(normalized, lt + 7);
      if (openEnd < 0) break;
      templateChunks.push(normalized.slice(lastTemplateStart, lt));
      if (normalized[openEnd - 1] === "/") {
        cursor = openEnd + 1;
        lastTemplateStart = cursor;
        continue;
      }
      const attrs = normalized.slice(lt + 7, openEnd);
      const closed = findClosingScriptTag(normalized, openEnd + 1);
      if (!closed) break;
      scripts.push({
        openStart: lt,
        bodyStart: openEnd + 1,
        bodyEnd: closed.bodyEnd,
        closeEnd: closed.closeEnd,
        attrs,
      });
      cursor = closed.closeEnd;
      lastTemplateStart = cursor;
      continue;
    }

    cursor = lt + 1;
  }

  templateChunks.push(normalized.slice(lastTemplateStart));
  return { scripts, templateText: templateChunks.join(" ") };
}

function isUnsupportedScriptLang(attrs: string): boolean {
  const match = /\blang\s*=\s*(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(attrs);
  const lang = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "")
    .trim()
    .toLowerCase();
  if (!lang) return false;
  return (
    lang !== "ts" &&
    lang !== "typescript" &&
    lang !== "js" &&
    lang !== "javascript"
  );
}

function maskPreservingNewlinesAndTrailingIndent(
  slice: string,
  padLastLineWithSpaces: boolean,
): string {
  const lines = slice.split("\n");
  if (lines.length === 1) {
    return padLastLineWithSpaces ? " ".repeat(slice.length) : "";
  }
  const lastLine = lines[lines.length - 1] ?? "";
  const tailSpaces = padLastLineWithSpaces ? " ".repeat(lastLine.length) : "";
  return `${"\n".repeat(lines.length - 1)}${tailSpaces}`;
}

function collectBindingIdentifiers(
  name: ts.BindingName,
  out: Set<string>,
): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  for (const el of name.elements) {
    if (ts.isBindingElement(el)) {
      collectBindingIdentifiers(el.name, out);
    }
  }
}

function collectImportClauseIdentifiers(
  clause: ts.ImportClause | undefined,
  out: Set<string>,
): void {
  if (!clause || clause.isTypeOnly) return;
  if (clause.name) out.add(clause.name.text);
  const bindings = clause.namedBindings;
  if (!bindings) return;
  if (ts.isNamespaceImport(bindings)) {
    out.add(bindings.name.text);
    return;
  }
  for (const spec of bindings.elements) {
    if (!spec.isTypeOnly) out.add(spec.name.text);
  }
}

function collectTopLevelValueIdentifiers(sf: ts.SourceFile): string[] {
  const names = new Set<string>();
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      collectImportClauseIdentifiers(stmt.importClause, names);
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingIdentifiers(decl.name, names);
      }
      continue;
    }
    if (
      (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
      stmt.name
    ) {
      names.add(stmt.name.text);
    }
  }
  return [...names];
}

function collectTemplateWordSet(templateText: string): ReadonlySet<string> {
  const words = new Set<string>();
  for (const m of templateText.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)) {
    if (m[0]) words.add(m[0]);
  }
  return words;
}

function rewriteRelativeSpecifiersPreservingLines(
  code: string,
  sf: ts.SourceFile,
  sourceFileDir: string,
  targetFileDir: string,
): string {
  const replacements: Array<{
    start: number;
    end: number;
    replacement: string;
  }> = [];

  const recordLiteral = (lit: ts.StringLiteralLike): void => {
    const rawSpec = lit.text;
    if (!rawSpec.startsWith("./") && !rawSpec.startsWith("../")) return;
    const absTarget = path.resolve(sourceFileDir, rawSpec);
    let rewritten = toPosixPath(path.relative(targetFileDir, absTarget));
    if (!rewritten.startsWith(".")) {
      rewritten = `./${rewritten}`;
    }
    if (rewritten === rawSpec) return;
    replacements.push({
      start: lit.getStart(sf),
      end: lit.getEnd(),
      replacement: JSON.stringify(rewritten),
    });
  };

  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      recordLiteral(node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1
    ) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg)) {
        recordLiteral(arg);
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      recordLiteral(node.argument.literal);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (replacements.length === 0) return code;
  replacements.sort((a, b) => b.start - a.start);
  let current = code;
  for (const r of replacements) {
    current = `${current.slice(0, r.start)}${r.replacement}${current.slice(r.end)}`;
  }
  return current;
}

/**
 * `.svelte` ソースから元の行・列番号を保持した TypeScript スクリプトコードを抽出し、
 * テンプレート側で参照されている識別子のダミー参照を末尾に補完する
 */
export function extractSvelteTypeScriptForLint(
  svelteSource: string,
  options: ExtractSvelteScriptOptions = {},
): ExtractedSvelteScript {
  const normalized = svelteSource.replace(/\r\n/g, "\n");
  const { scripts, templateText } = scanSvelteScriptSpans(normalized);
  const validScripts = scripts.filter(
    (span) => !isUnsupportedScriptLang(span.attrs),
  );
  if (validScripts.length === 0) {
    return {
      code: null,
      scriptCount: 0,
      referencedTemplateIdentifiers: [],
    };
  }

  const parts: string[] = [];
  let cursor = 0;

  for (const span of validScripts) {
    const beforeBody = normalized.slice(cursor, span.bodyStart);
    const body = normalized.slice(span.bodyStart, span.bodyEnd);
    const bodyStartsImmediately = !body.startsWith("\n");
    parts.push(
      maskPreservingNewlinesAndTrailingIndent(
        beforeBody,
        bodyStartsImmediately,
      ),
    );
    parts.push(body);
    cursor = span.bodyEnd;
  }

  let extracted = parts.join("");
  const sf = ts.createSourceFile(
    "__extracted__.svelte.ts",
    extracted,
    ts.ScriptTarget.Latest,
    true,
  );

  const declaredIds = collectTopLevelValueIdentifiers(sf);
  const templateWords = collectTemplateWordSet(templateText);
  const referenced = declaredIds.filter((id) => templateWords.has(id));

  if (options.sourceFileDir && options.targetFileDir) {
    extracted = rewriteRelativeSpecifiersPreservingLines(
      extracted,
      sf,
      options.sourceFileDir,
      options.targetFileDir,
    );
  }

  if (referenced.length > 0) {
    extracted = `${extracted}\nvoid [${referenced.join(", ")}];\n`;
  } else if (!extracted.endsWith("\n")) {
    extracted = `${extracted}\n`;
  }

  return {
    code: extracted,
    scriptCount: validScripts.length,
    referencedTemplateIdentifiers: referenced,
  };
}

function collectLintableSvelteFiles(
  rootDir: string,
  ignorePatterns: readonly string[],
): string[] {
  const extraDirs = new Set<string>();
  const globs: Bun.Glob[] = [];
  for (const pat of ignorePatterns) {
    const clean = pat.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!clean) continue;
    const dirOnly = /^([A-Za-z0-9_.-]+)\/\*\*$/.exec(clean);
    if (dirOnly?.[1]) extraDirs.add(dirOnly[1]);
    globs.push(new Bun.Glob(clean));
  }
  return walkRepositoryFiles(rootDir, rootDir, extraDirs).filter(
    (rel) => rel.endsWith(".svelte") && !globs.some((g) => g.match(rel)),
  );
}

function rewriteTempPathsInLintOutput(
  output: string,
  pathMappings: ReadonlyArray<{
    readonly absVirtual: string;
    readonly relVirtualFromRoot: string;
    readonly relFromStage: string;
    readonly originalRel: string;
  }>,
): string {
  let text = output;
  for (const item of pathMappings) {
    const absPosix = toPosixPath(item.absVirtual);
    const absWin = item.absVirtual.replace(/\//g, "\\");
    const relPosix = toPosixPath(item.relVirtualFromRoot);
    const relWin = item.relVirtualFromRoot.replace(/\//g, "\\");
    const stagePosix = toPosixPath(item.relFromStage);
    const stageWin = item.relFromStage.replace(/\//g, "\\");
    for (const candidate of [
      absPosix,
      absWin,
      relPosix,
      relWin,
      stagePosix,
      stageWin,
    ]) {
      if (candidate.length > 0 && text.includes(candidate)) {
        text = text.replaceAll(candidate, item.originalRel);
      }
    }
  }
  return text;
}

function buildStageCompilerOptions(
  rootDir: string,
  stageDir: string,
  rawOptions: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...rawOptions };
  delete out["rootDir"];
  delete out["rootDirs"];
  delete out["outDir"];
  delete out["tsBuildInfoFile"];

  const rawBaseUrl = out["baseUrl"];
  if (typeof rawBaseUrl === "string" && rawBaseUrl.length > 0) {
    out["baseUrl"] = toPosixPath(
      path.relative(stageDir, path.resolve(rootDir, rawBaseUrl)),
    );
  } else if (out["paths"] && typeof out["paths"] === "object") {
    const rawPaths = out["paths"] as Record<string, unknown>;
    const rebasedPaths: Record<string, string[]> = {};
    for (const [alias, targets] of Object.entries(rawPaths)) {
      if (!Array.isArray(targets)) continue;
      rebasedPaths[alias] = targets
        .filter((t): t is string => typeof t === "string")
        .map((t) => {
          const abs = path.resolve(rootDir, t);
          const rel = toPosixPath(path.relative(stageDir, abs));
          return rel.startsWith(".") ? rel : `./${rel}`;
        });
    }
    out["paths"] = rebasedPaths;
  }

  if (Array.isArray(out["typeRoots"])) {
    out["typeRoots"] = (out["typeRoots"] as unknown[])
      .filter((t): t is string => typeof t === "string")
      .map((t) =>
        toPosixPath(path.relative(stageDir, path.resolve(rootDir, t))),
      );
  }

  return out;
}

function buildStageTsconfig(
  rootDir: string,
  stageDir: string,
  ambientDtsFiles: readonly string[],
): Record<string, unknown> {
  const rootTsconfigPath = path.join(rootDir, "tsconfig.json");
  let extendsField: string | undefined;
  let compilerOptions: Record<string, unknown> = {
    strict: true,
    target: "ESNext",
    module: "ESNext",
    moduleResolution: "bundler",
  };

  if (existsSync(rootTsconfigPath)) {
    extendsField = toPosixPath(path.relative(stageDir, rootTsconfigPath));
    const readRes = ts.readConfigFile(rootTsconfigPath, (p) =>
      ts.sys.readFile(p),
    );
    const cfgObj =
      readRes.config && typeof readRes.config === "object"
        ? (readRes.config as Record<string, unknown>)
        : null;
    if (
      cfgObj?.["compilerOptions"] &&
      typeof cfgObj["compilerOptions"] === "object"
    ) {
      compilerOptions = buildStageCompilerOptions(
        rootDir,
        stageDir,
        cfgObj["compilerOptions"] as Record<string, unknown>,
      );
    }
  }

  return {
    ...(extendsField ? { extends: extendsField } : {}),
    compilerOptions,
    include: [
      "./__ank_svelte_ambient__.d.ts",
      "./extracted/**/*.ts",
      ...ambientDtsFiles.map((rel) =>
        toPosixPath(path.relative(stageDir, path.join(rootDir, rel))),
      ),
    ],
    exclude: [],
  };
}
/** `.svelte` 群から `<script>` を抽出し、Type-Aware `bun lint` で検査する */
export function runSvelteExtractedTypeAwareLint(params: {
  readonly runner: CommandRunner;
  readonly rootDir: string;
  readonly lintCfg: LintConfig | undefined;
  readonly publicEntryFiles: readonly string[];
}): boolean {
  const { runner, rootDir, lintCfg, publicEntryFiles } = params;
  const ignorePatterns = resolveBunLintIgnorePatterns(lintCfg);
  const svelteFiles = collectLintableSvelteFiles(rootDir, ignorePatterns);
  if (svelteFiles.length === 0) return false;

  const svelteCheckDir = path.join(rootDir, ".svelte-check");
  const hadSvelteCheckDir = existsSync(svelteCheckDir);
  mkdirSync(svelteCheckDir, { recursive: true });
  const stageDir = mkdtempSync(path.join(svelteCheckDir, "ank-svelte-lint-"));
  const extractedRoot = path.join(stageDir, "extracted");

  try {
    mkdirSync(extractedRoot, { recursive: true });

    const mappings: Array<{
      readonly absVirtual: string;
      readonly relVirtualFromRoot: string;
      readonly relFromStage: string;
      readonly originalRel: string;
    }> = [];
    const extractedRels: string[] = [];
    const multiScriptRels: string[] = [];

    for (const relSvelte of svelteFiles) {
      const absSvelte = path.join(rootDir, relSvelte);
      const source = readFileSync(absSvelte, "utf8");
      const virtualAbs = path.join(extractedRoot, `${relSvelte}.ts`);
      const virtualDir = path.dirname(virtualAbs);
      const extracted = extractSvelteTypeScriptForLint(source, {
        sourceFileDir: path.dirname(absSvelte),
        targetFileDir: virtualDir,
      });
      if (extracted.code === null) continue;

      mkdirSync(virtualDir, { recursive: true });
      writeFileSync(virtualAbs, extracted.code, "utf8");

      const relVirtual = toPosixPath(path.relative(rootDir, virtualAbs));
      const relFromStage = toPosixPath(path.relative(stageDir, virtualAbs));
      mappings.push({
        absVirtual: virtualAbs,
        relVirtualFromRoot: relVirtual,
        relFromStage,
        originalRel: relSvelte,
      });
      extractedRels.push(relVirtual, relFromStage, `**/${relFromStage}`);
      if (extracted.scriptCount > 1) {
        multiScriptRels.push(relVirtual, relFromStage, `**/${relFromStage}`);
      }
    }

    if (extractedRels.length === 0) return false;

    const ambientPath = path.join(stageDir, "__ank_svelte_ambient__.d.ts");
    writeFileSync(ambientPath, SVELTE_LINT_AMBIENT_DTS, "utf8");

    const ambientDtsFiles = walkRepositoryFiles(rootDir).filter(
      (rel) => rel.endsWith(".d.ts") && !rel.startsWith("dist/"),
    );
    const stageTsconfig = buildStageTsconfig(
      rootDir,
      stageDir,
      ambientDtsFiles,
    );
    const stageTsconfigPath = path.join(stageDir, "tsconfig.svelte-lint.json");
    writeFileSync(
      stageTsconfigPath,
      JSON.stringify(stageTsconfig, null, 2),
      "utf8",
    );

    const oxlintConfig = buildBunLintConfig({
      lint: lintCfg,
      publicEntryFiles,
      svelteExtractedFiles: extractedRels,
      multiScriptSvelteExtractedFiles: multiScriptRels,
    });
    const configPath = path.join(stageDir, "oxlint.svelte.json");
    writeFileSync(configPath, JSON.stringify(oxlintConfig, null, 2), "utf8");

    const BATCH_SIZE = 200;
    for (let offset = 0; offset < mappings.length; offset += BATCH_SIZE) {
      const batch = mappings.slice(offset, offset + BATCH_SIZE);
      const args = [
        "bun",
        "lint",
        "--no-script",
        "--no-ignore",
        "-c",
        configPath,
        "--tsconfig",
        stageTsconfigPath,
        "--type-aware",
        "--deny-warnings",
        "--report-unused-disable-directives",
        "--format=agent",
        ...batch.map((m) => m.relVirtualFromRoot),
      ];

      const res = runner(args, { cwd: rootDir });
      if (res.exitCode !== 0) {
        const rawOut = [res.stdout.trim(), res.stderr.trim()]
          .filter((s) => s.length > 0)
          .join("\n");
        const rewrittenOut = rewriteTempPathsInLintOutput(rawOut, mappings);
        throw new Error(
          `[svelte-script-lint] 失敗 (exit ${res.exitCode})${rewrittenOut ? `:\n${rewrittenOut}` : ""}`,
        );
      }
    }

    return true;
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
    if (!hadSvelteCheckDir) {
      rmSync(svelteCheckDir, { recursive: true, force: true });
    }
  }
}

function resolveToolkitModuleFileUrl(specifier: string): string {
  const req = createRequire(import.meta.url);
  return pathToFileURL(req.resolve(specifier)).href;
}

/**
 * `bun lint -c <eslint.config.mjs>` で `.svelte` / `.svelte.ts` を直接 AST 検査する 標準
 * ESLint Flat Config モジュール文字列を生成する
 */
export function buildSvelteFlatConfigMjs(options: {
  readonly lint?: LintConfig;
  readonly ignorePatterns?: readonly string[];
}): string {
  const sveltePluginUrl = resolveToolkitModuleFileUrl("eslint-plugin-svelte");
  const svelteParserUrl = resolveToolkitModuleFileUrl("svelte-eslint-parser");
  const tsParserUrl = resolveToolkitModuleFileUrl("@typescript-eslint/parser");

  const ignorePatterns =
    options.ignorePatterns ?? resolveBunLintIgnorePatterns(options.lint);

  const customSvelteRules: Record<string, unknown> = {
    "prefer-const": "off",
    "svelte/prefer-const": "error",
    // $derived.by 等の純粋ローカル計算内の new Set() / new Map() に対する過剰誤検知を抑止
    "svelte/prefer-svelte-reactivity": "off",
    // renderSafeReadmeMarkdown 等サニタイズ済み HTML 注入を許容（個別リポで error 上書き可）
    "svelte/no-at-html-tags": "off",
    "svelte/require-each-key": "error",
    "svelte/button-has-type": "error",
    "svelte/no-unnecessary-state-wrap": "error",
    "svelte/no-svelte-internal": "error",
    "svelte/no-dupe-else-if-blocks": "error",
    "svelte/no-dupe-style-properties": "error",
    "svelte/no-dupe-on-directives": "error",
    "svelte/no-dupe-use-directives": "error",
    "svelte/no-dom-manipulating": "error",
    "svelte/no-object-in-text-mustaches": "error",
    "svelte/no-shorthand-style-property-overrides": "error",
    "svelte/no-unknown-style-directive-property": "error",
    ...options.lint?.svelteRules,
  };

  return [
    `import tsParser from ${JSON.stringify(tsParserUrl)};`,
    `import sveltePlugin from ${JSON.stringify(sveltePluginUrl)};`,
    `import svelteParser from ${JSON.stringify(svelteParserUrl)};`,
    "",
    "export default [",
    `  { ignores: ${JSON.stringify(ignorePatterns)} },`,
    '  ...sveltePlugin.configs["flat/recommended"].map((cfg) => ({',
    "    ...cfg,",
    '    files: cfg.files ?? ["**/*.svelte", "**/*.svelte.ts", "**/*.svelte.js"],',
    "  })),",
    "  {",
    '    files: ["**/*.svelte", "**/*.svelte.ts", "**/*.svelte.js"],',
    "    languageOptions: {",
    "      parser: svelteParser,",
    "      parserOptions: {",
    "        parser: tsParser,",
    "      },",
    "    },",
    `    rules: ${JSON.stringify(customSvelteRules, null, 2)},`,
    "  },",
    "];",
    "",
  ].join("\n");
}

/** `eslint-plugin-svelte` + `bun lint` による Svelte 5 テンプレート・Runes AST 検査を実行する */
export function runSvelteTemplateAstLint(params: {
  readonly runner: CommandRunner;
  readonly rootDir: string;
  readonly lintCfg: LintConfig | undefined;
}): boolean {
  const { runner, rootDir, lintCfg } = params;
  const ignorePatterns = resolveBunLintIgnorePatterns(lintCfg);
  const hasTargets = walkRepositoryFiles(rootDir).some(
    (rel) => rel.endsWith(".svelte") || rel.endsWith(".svelte.ts"),
  );
  if (!hasTargets) return false;

  const tempDir = mkdtempSync(path.join(tmpdir(), "ank-svelte-flat-"));
  const flatConfigPath = path.join(tempDir, "eslint.config.mjs");
  try {
    writeFileSync(
      flatConfigPath,
      buildSvelteFlatConfigMjs({ lint: lintCfg, ignorePatterns }),
      "utf8",
    );
    const args = [
      "bun",
      "lint",
      "--no-script",
      "-c",
      flatConfigPath,
      "--deny-warnings",
      "--report-unused-disable-directives",
      "--format=agent",
      ...ignorePatterns.map((p) => `--ignore-pattern=${p}`),
    ];
    const res = runner(args, { cwd: rootDir });
    if (res.exitCode !== 0) {
      const out = [res.stdout.trim(), res.stderr.trim()]
        .filter((s) => s.length > 0)
        .join("\n");
      throw new Error(
        `[svelte-lint] 失敗 (exit ${res.exitCode})${out ? `:\n${out}` : ""}`,
      );
    }
    return true;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
