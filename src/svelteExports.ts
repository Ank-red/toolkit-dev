/**
 * Svelte 5 / TypeScript ライブラリ向け共通 `dist/` パッケージビルダーおよび Props / Snippet 検証基盤
 * (`@ankred/toolkit-dev/svelteExports`)
 *
 * 呼び出し側パッケージから `svelte/compiler` の `compile` / `compileModule` を注入して以下を実行する。
 *
 * 1. `.ts` -> `.js` + `.d.ts`（`Bun.Transpiler` + TypeScript Compiler API）
 * 2. `.svelte.ts` -> 純粋 JS + Runes の `.svelte.js` +
 *    `.svelte.d.ts`（`compileModule()` 検証付き）
 * 3. `.svelte` -> `<script>` およびテンプレート `{#snippet name(param: Type)}` から TS 型・`?`
 *    を剥離した 純粋 JS `.svelte` + `.svelte.d.ts` + `.d.svelte.ts`（`compile()` 検証付き）
 * 4. 公開 `<Component>Props`（`extends` 継承含む）と `.svelte` `$props()` 分割代入の 1:1 整合検査および
 *    イベントコールバック Prop 名の camelCase 強制（`/^on[a-z]/` 禁止）
 * 5. `svelte.d.ts` -> `.svelte` 解決非依存の純粋 TypeScript 型定義
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";

/** プレイグラウンド専用でライブラリ公開対象から除外する既定の `src/` 相対パス */
export const DEFAULT_SVELTE_EXPORT_EXCLUDED_FILES: ReadonlySet<string> =
  new Set(["main.ts", "App.svelte", "app.css", "app.d.ts"]);

/** `.d.ts` 生成時のみ使用する最小 Svelte 5 Runes / BeerCSS 仮想アンビエント宣言 */
export const DEFAULT_SVELTE_VIRTUAL_AMBIENT_DTS = `declare function $state<T>(initial: T): T;
declare function $state<T>(): T | undefined;
declare namespace $state {
  function raw<T>(initial: T): T;
  function raw<T>(): T | undefined;
  function snapshot<T>(state: T): T;
}
declare function $bindable<T>(fallback?: T): T;
declare function $derived<T>(expression: T): T;
declare namespace $derived {
  function by<T>(fn: () => T): T;
}
declare function $effect(fn: () => void | (() => void)): void;
declare function $props<T>(): T;
declare namespace $props {
  function id(): string;
}
declare function ui(selector?: string, ...args: unknown[]): unknown;
`;

/** 注入された `svelte/compiler` 互換インタフェース */
export interface SvelteCompilerLike {
  /** `.svelte` コンポーネントをクライアントコードへコンパイル検証する関数 */
  readonly compile: (
    source: string,
    options: { filename: string; generate: "client" },
  ) => unknown;
  /** `.svelte.ts` / `.svelte.js` Runes モジュールをコンパイル検証する関数 */
  readonly compileModule: (
    source: string,
    options: { filename: string; generate: "client" },
  ) => unknown;
}

/** 公開 Svelte コンポーネントの型定義生成・Props 検証仕様 */
export interface SvelteComponentExportSpec {
  /** コンポーネント名（例: `"BarTitle"`） */
  readonly name: string;
  /** `propsSourceModule` 内の公開 Props インターフェース名（例: `"BarTitleProps"`） */
  readonly propsName: string;
  /** `src/` 基準の `.svelte` 相対パス（省略時は `components/<name>.svelte`） */
  readonly componentPath?: string;
  /** 生成する `.d.ts` に付与する JSDoc 説明 */
  readonly description?: string;
  /** `bind:this` で公開するコンポーネントインスタンスエクスポート型式（任意） */
  readonly exportsType?: string;
  /** `exportsType` 等で参照する `./core/types.js` 由来の追加型名一覧 */
  readonly extraComponentTypeImports?: readonly string[];
}

/** 公開 Props 整合性・命名規約ガードの詳細オプション */
export interface SveltePropsGuardOptions {
  /** `/^on[a-z]/` 禁止ルールから例外的に除外する非イベント Prop 名一覧 */
  readonly allowedLowercaseOnProps?: readonly string[];
}

/** `buildSvelteLibraryExports` の構成設定 */
export interface SvelteLibraryExportsConfig {
  /** 対象パッケージのルートディレクトリ */
  readonly rootDir: string;
  /** 一時ディレクトリ接頭辞に用いるラベル（例: `"toolkit-ui"`） */
  readonly packageLabel: string;
  /** 呼び出し側から注入する `svelte/compiler` 実装 */
  readonly compiler: SvelteCompilerLike;
  /** 公開 Svelte コンポーネント定義一覧 */
  readonly componentSpecs: readonly SvelteComponentExportSpec[];
  /**
   * 公開 Props 型を単一正本として置く `src/` 相対モジュールパス（拡張子なし、既定:
   * `"core/svelteComponentProps"`）
   */
  readonly propsSourceModule?: string;
  /** `dist/svelte.d.ts` 先頭で `./core/types.js` から追加 import する型名一覧 */
  readonly svelteEntryExtraTypeImports?: readonly string[];
  /** `dist/svelte.d.ts` 末尾へ追記する値・型再エクスポート宣言文字列 */
  readonly svelteEntryExtraDts?: string;
  /** `.d.ts` 生成時の仮想アンビエント宣言（省略時は既定の Svelte 5 / BeerCSS 宣言） */
  readonly virtualAmbientDts?: string;
  /** 公開対象から除外する `src/` 相対パス集合 */
  readonly excludedFiles?: ReadonlySet<string>;
  /** `.css` ファイルを `dist/` へコピーするか（既定: `true`） */
  readonly copyCssFiles?: boolean;
  /** 公開 Props と `.svelte` `$props()` の 1:1 整合・camelCase 命名検査を行うか（既定: `true`） */
  readonly verifyComponentProps?: boolean | SveltePropsGuardOptions;
}

/** `buildSvelteLibraryExports` の実行オプション */
export interface BuildSvelteExportsOptions {
  /** `dist/` へ実際に書き出すか（既定: `true`） */
  readonly write?: boolean;
  /** 生成後に `bun fmt` で整形するか（既定: `true`） */
  readonly format?: boolean;
}

/** `verifySvelteComponentProps` の入力パラメータ */
export interface VerifySvelteComponentPropsParams {
  /** `src/` ディレクトリの絶対パス */
  readonly srcDir: string;
  /** `src/` 相対の公開 Props 正本モジュール（拡張子なし、例: `"core/svelteComponentProps"`） */
  readonly propsSourceModule: string;
  /** 検査対象の公開コンポーネント一覧 */
  readonly componentSpecs: readonly SvelteComponentExportSpec[];
  /** ガード詳細オプション */
  readonly guardOptions?: SveltePropsGuardOptions;
}

const tsTranspiler = new Bun.Transpiler({
  loader: "ts",
});

function transpileLibrarySourceFiles(
  srcDir: string,
  outDir: string,
  libFiles: readonly string[],
  compiler: SvelteCompilerLike,
): string[] {
  const tsFiles: string[] = [];

  for (const relPosix of libFiles) {
    const absInput = path.resolve(srcDir, relPosix);
    const source = readFileSync(absInput, "utf8");

    if (relPosix.endsWith(".css")) {
      const outPath = path.resolve(outDir, relPosix);
      mkdirSync(path.dirname(outPath), { recursive: true });
      writeFileSync(outPath, source.replace(/\r\n/g, "\n"), "utf8");
      continue;
    }

    if (relPosix.endsWith(".svelte")) {
      const outPath = path.resolve(outDir, relPosix);
      mkdirSync(path.dirname(outPath), { recursive: true });
      const svelteOutput = stripTsFromSvelteComponent(
        source,
        relPosix,
        compiler,
      );
      writeFileSync(outPath, svelteOutput, "utf8");
      continue;
    }

    if (relPosix.endsWith(".ts")) {
      tsFiles.push(relPosix);
      const outRel = relPosix.replace(/\.ts$/, ".js");
      const outPath = path.resolve(outDir, outRel);
      mkdirSync(path.dirname(outPath), { recursive: true });
      const jsOutput = transpileTypeScriptToJs(source, relPosix);

      if (outRel.endsWith(".svelte.js")) {
        compiler.compileModule(jsOutput, {
          filename: outRel,
          generate: "client",
        });
      }

      writeFileSync(outPath, jsOutput, "utf8");
    }
  }

  return tsFiles;
}

function writeComponentAndEntryDeclarations(
  outDir: string,
  config: SvelteLibraryExportsConfig,
  propsSourceModule: string,
): void {
  const outComponentsDir = path.resolve(outDir, "components");
  mkdirSync(outComponentsDir, { recursive: true });
  for (const spec of config.componentSpecs) {
    const componentDts = buildComponentDts(spec, propsSourceModule);
    writeFileSync(
      path.resolve(outComponentsDir, `${spec.name}.svelte.d.ts`),
      componentDts,
      "utf8",
    );
    writeFileSync(
      path.resolve(outComponentsDir, `${spec.name}.d.svelte.ts`),
      componentDts,
      "utf8",
    );
  }
  writeFileSync(
    path.resolve(outDir, "svelte.d.ts"),
    buildSvelteEntryDts(config, propsSourceModule),
    "utf8",
  );
}

/** Svelte 5 / TS ライブラリ `src/` から公開用 `dist/` を一時領域で生成・検証し、成功時のみアトミック差し替えする */
export async function buildSvelteLibraryExports(
  config: SvelteLibraryExportsConfig,
  options: BuildSvelteExportsOptions = {},
): Promise<Record<string, string>> {
  const root = path.resolve(config.rootDir);
  const srcDir = path.resolve(root, "src");
  const shouldWrite = options.write ?? true;
  const shouldFormat = options.format ?? true;
  const propsSourceModule = (
    config.propsSourceModule ?? "core/svelteComponentProps"
  )
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\.(?:d\.)?ts$/, "");
  const excludedFiles =
    config.excludedFiles ?? DEFAULT_SVELTE_EXPORT_EXCLUDED_FILES;
  const copyCssFiles = config.copyCssFiles ?? true;
  const safeLabel =
    config.packageLabel.replace(/[^a-zA-Z0-9_-]/g, "-") || "svelte-lib";

  if (config.verifyComponentProps !== false) {
    const guardOptions =
      typeof config.verifyComponentProps === "object"
        ? config.verifyComponentProps
        : undefined;
    verifySvelteComponentProps({
      srcDir,
      propsSourceModule,
      componentSpecs: config.componentSpecs,
      guardOptions,
    });
  }

  const cacheParent = path.resolve(root, "node_modules", ".cache");
  mkdirSync(cacheParent, { recursive: true });
  const stageDir = mkdtempSync(path.join(cacheParent, `${safeLabel}-dts-`));
  const outDir = mkdtempSync(path.join(tmpdir(), `${safeLabel}-exports-`));

  try {
    const libFiles = collectLibraryFiles(srcDir, excludedFiles, copyCssFiles);
    const tsFiles = transpileLibrarySourceFiles(
      srcDir,
      outDir,
      libFiles,
      config.compiler,
    );

    emitDeclarationFiles({
      rootDir: root,
      srcDir,
      tsRelPaths: tsFiles,
      stageDir,
      outDir,
      config,
      propsSourceModule,
    });
    assertSingleSourceComponentProps(
      outDir,
      propsSourceModule,
      config.componentSpecs,
    );
    writeComponentAndEntryDeclarations(outDir, config, propsSourceModule);

    const emittedFiles = collectAllFilesRecursive(outDir);
    if (shouldFormat && emittedFiles.length > 0) {
      const fmtProc = Bun.spawnSync(
        ["bun", "fmt", "--no-script", "--", ...emittedFiles],
        {
          cwd: outDir,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      if (fmtProc.exitCode !== 0) {
        const stderr = new TextDecoder().decode(fmtProc.stderr).trim();
        throw new Error(
          `dist/ の bun fmt に失敗しました: ${stderr || `exitCode=${fmtProc.exitCode}`}`,
        );
      }
    }

    const outputs: Record<string, string> = {};
    for (const rel of emittedFiles) {
      outputs[rel] = readFileSync(path.resolve(outDir, rel), "utf8").replace(
        /\r\n/g,
        "\n",
      );
    }

    if (shouldWrite) {
      const distDir = path.resolve(root, "dist");
      rmSync(distDir, { recursive: true, force: true });
      cpSync(outDir, distDir, { recursive: true });
    }

    return outputs;
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
}

function skipJsStringOrComment(code: string, idx: number): number | null {
  const ch = code[idx];
  if (ch === '"' || ch === "'") {
    let i = idx + 1;
    while (i < code.length) {
      if (code[i] === "\\") {
        i += 2;
        continue;
      }
      if (code[i] === ch) return i + 1;
      i += 1;
    }
    return code.length;
  }
  if (ch === "`") {
    let i = idx + 1;
    while (i < code.length) {
      if (code[i] === "\\") {
        i += 2;
        continue;
      }
      if (code[i] === "`") return i + 1;
      if (code[i] === "$" && code[i + 1] === "{") {
        i = skipBalancedGroup(code, i + 2, "{", "}");
        continue;
      }
      i += 1;
    }
    return code.length;
  }
  if (ch === "/" && code[idx + 1] === "/") {
    const nl = code.indexOf("\n", idx + 2);
    return nl < 0 ? code.length : nl + 1;
  }
  if (ch === "/" && code[idx + 1] === "*") {
    const end = code.indexOf("*/", idx + 2);
    return end < 0 ? code.length : end + 2;
  }
  return null;
}

function skipBalancedGroup(
  code: string,
  afterOpenIdx: number,
  openCh: string,
  closeCh: string,
): number {
  let depth = 1;
  let i = afterOpenIdx;
  while (i < code.length && depth > 0) {
    const jumped = skipJsStringOrComment(code, i);
    if (jumped !== null) {
      i = jumped;
      continue;
    }
    if (code[i] === openCh) depth += 1;
    else if (code[i] === closeCh) depth -= 1;
    i += 1;
  }
  return i;
}

function isTagBoundary(ch: string | undefined): boolean {
  return ch === undefined || ch === ">" || ch === "/" || /\s/.test(ch);
}

function findTagOpenEnd(source: string, fromIdx: number): number {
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

function skipRawElement(
  source: string,
  ltIdx: number,
  tagName: "script" | "style",
): number | null {
  const prefix = `<${tagName}`;
  if (
    source.slice(ltIdx, ltIdx + prefix.length).toLowerCase() !== prefix ||
    !isTagBoundary(source[ltIdx + prefix.length])
  ) {
    return null;
  }
  const openEnd = findTagOpenEnd(source, ltIdx + prefix.length);
  if (openEnd < 0) return source.length;
  if (source[openEnd - 1] === "/") return openEnd + 1;

  if (tagName === "style") {
    const closeRe = /<\/style\s*>/gi;
    closeRe.lastIndex = openEnd + 1;
    const m = closeRe.exec(source);
    return m ? m.index + m[0].length : source.length;
  }

  let i = openEnd + 1;
  while (i < source.length) {
    const jumped = skipJsStringOrComment(source, i);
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
      return gt < 0 ? source.length : gt + 1;
    }
    i += 1;
  }
  return source.length;
}

function stripSnippetParamsViaTranspiler(
  genericsText: string,
  rawParams: string,
  fileName: string,
): string {
  if (rawParams.trim().length === 0) return "";
  const wrapper = `function __ank_snippet__${genericsText}(${rawParams}) {}`;
  let jsWrapper: string;
  try {
    jsWrapper = tsTranspiler.transformSync(wrapper);
  } catch (err) {
    throw new Error(
      `${fileName} の {#snippet} パラメータ型剥離に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const openParen = jsWrapper.indexOf("(");
  if (openParen < 0) return rawParams;
  const afterCloseParen = skipBalancedGroup(jsWrapper, openParen + 1, "(", ")");
  return jsWrapper.slice(openParen + 1, afterCloseParen - 1).trim();
}

interface ParsedSnippetHeader {
  readonly fullEnd: number;
  readonly replacement: string;
}

function tryTransformSnippetAtBrace(
  source: string,
  braceIdx: number,
  fileName: string,
): ParsedSnippetHeader | null {
  const headMatch = /^\{\s*#snippet\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
    source.slice(braceIdx),
  );
  const snippetName = headMatch?.[1];
  if (!headMatch || !snippetName) return null;

  let cursor = braceIdx + headMatch[0].length;
  while (cursor < source.length && /\s/.test(source[cursor] ?? "")) {
    cursor += 1;
  }

  let genericsText = "";
  if (source[cursor] === "<") {
    const afterAngle = skipBalancedGroup(source, cursor + 1, "<", ">");
    if (afterAngle > source.length) return null;
    genericsText = source.slice(cursor, afterAngle);
    cursor = afterAngle;
    while (cursor < source.length && /\s/.test(source[cursor] ?? "")) {
      cursor += 1;
    }
  }

  if (source[cursor] !== "(") {
    return null;
  }

  const openParenIdx = cursor;
  const afterCloseParen = skipBalancedGroup(source, openParenIdx + 1, "(", ")");
  if (afterCloseParen > source.length || source[afterCloseParen - 1] !== ")") {
    return null;
  }

  let closeBraceIdx = afterCloseParen;
  while (
    closeBraceIdx < source.length &&
    /\s/.test(source[closeBraceIdx] ?? "")
  ) {
    closeBraceIdx += 1;
  }
  if (source[closeBraceIdx] !== "}") {
    return null;
  }

  const rawParams = source.slice(openParenIdx + 1, afterCloseParen - 1);
  const cleanedParams = stripSnippetParamsViaTranspiler(
    genericsText,
    rawParams,
    fileName,
  );

  return {
    fullEnd: closeBraceIdx + 1,
    replacement: `{#snippet ${snippetName}(${cleanedParams})}`,
  };
}

/**
 * `.svelte` テンプレート内のローカル `{#snippet name(param: Type)}` パラメータリストから TypeScript
 * 型注釈・ジェネリクス・オプショナル `?` を安全に除去する
 *
 * `<script>`・`<style>`・HTML コメント内は一切変更せず、文字列リテラルやデフォルト値式を保持する。
 */
export function stripTsFromSvelteSnippets(
  svelteSource: string,
  fileName = "Component.svelte",
): string {
  if (!svelteSource.includes("#snippet")) return svelteSource;

  const chunks: string[] = [];
  let cursor = 0;
  let lastCopied = 0;
  let changed = false;

  while (cursor < svelteSource.length) {
    const ch = svelteSource[cursor];
    if (ch === "<") {
      if (svelteSource.startsWith("<!--", cursor)) {
        const end = svelteSource.indexOf("-->", cursor + 4);
        cursor = end < 0 ? svelteSource.length : end + 3;
        continue;
      }
      const afterScript = skipRawElement(svelteSource, cursor, "script");
      if (afterScript !== null) {
        cursor = afterScript;
        continue;
      }
      const afterStyle = skipRawElement(svelteSource, cursor, "style");
      if (afterStyle !== null) {
        cursor = afterStyle;
        continue;
      }
      cursor += 1;
      continue;
    }

    if (ch === "{") {
      const transformed = tryTransformSnippetAtBrace(
        svelteSource,
        cursor,
        fileName,
      );
      if (transformed) {
        const originalSlice = svelteSource.slice(cursor, transformed.fullEnd);
        if (transformed.replacement !== originalSlice) {
          changed = true;
          chunks.push(svelteSource.slice(lastCopied, cursor));
          chunks.push(transformed.replacement);
          lastCopied = transformed.fullEnd;
        }
        cursor = transformed.fullEnd;
        continue;
      }
    }

    cursor += 1;
  }

  if (!changed) return svelteSource;
  chunks.push(svelteSource.slice(lastCopied));
  return chunks.join("");
}

interface ParsedSvelteRuntimeProps {
  readonly foundCall: boolean;
  readonly hasRest: boolean;
  readonly keys: ReadonlySet<string>;
}

function isInstanceScriptAttrs(attrs: string): boolean {
  return (
    !/\bmodule\b/i.test(attrs) && !/\bcontext\s*=\s*["']module["']/i.test(attrs)
  );
}

function extractInstanceScriptBodies(svelteSource: string): string[] {
  const bodies: string[] = [];
  let cursor = 0;
  while (cursor < svelteSource.length) {
    const lt = svelteSource.indexOf("<", cursor);
    if (lt < 0) break;
    if (svelteSource.startsWith("<!--", lt)) {
      const end = svelteSource.indexOf("-->", lt + 4);
      cursor = end < 0 ? svelteSource.length : end + 3;
      continue;
    }
    const afterStyle = skipRawElement(svelteSource, lt, "style");
    if (afterStyle !== null) {
      cursor = afterStyle;
      continue;
    }
    if (
      svelteSource.slice(lt, lt + 7).toLowerCase() === "<script" &&
      isTagBoundary(svelteSource[lt + 7])
    ) {
      const openEnd = findTagOpenEnd(svelteSource, lt + 7);
      const afterScript = skipRawElement(svelteSource, lt, "script");
      if (openEnd < 0 || afterScript === null) break;
      if (svelteSource[openEnd - 1] !== "/") {
        const attrs = svelteSource.slice(lt + 7, openEnd);
        const closeTagIdx = svelteSource
          .slice(0, afterScript)
          .toLowerCase()
          .lastIndexOf("</script");
        if (closeTagIdx > openEnd && isInstanceScriptAttrs(attrs)) {
          bodies.push(svelteSource.slice(openEnd + 1, closeTagIdx));
        }
      }
      cursor = afterScript;
      continue;
    }
    cursor = lt + 1;
  }
  return bodies;
}

function isPropsRuneCall(expr: ts.Expression, sf: ts.SourceFile): boolean {
  let target = expr;
  while (
    ts.isAsExpression(target) ||
    ts.isSatisfiesExpression(target) ||
    ts.isParenthesizedExpression(target)
  ) {
    target = target.expression;
  }
  return (
    ts.isCallExpression(target) &&
    target.expression.getText(sf).trim() === "$props"
  );
}

function extractBindingPropertyKey(
  el: ts.BindingElement,
  sf: ts.SourceFile,
): string | null {
  const rawNode = el.propertyName ?? el.name;
  if (
    ts.isIdentifier(rawNode) ||
    ts.isStringLiteral(rawNode) ||
    ts.isNumericLiteral(rawNode)
  ) {
    return rawNode.text;
  }
  if (ts.isComputedPropertyName(rawNode)) {
    const expr = rawNode.expression;
    if (ts.isStringLiteral(expr) || ts.isNumericLiteral(expr)) {
      return expr.text;
    }
  }
  const fallback = rawNode.getText(sf).trim();
  return fallback.length > 0 ? fallback : null;
}

interface MutableSvelteRuntimeProps {
  foundCall: boolean;
  hasRest: boolean;
  keys: Set<string>;
}

function collectPropsFromDeclaration(
  decl: ts.VariableDeclaration,
  sf: ts.SourceFile,
  state: MutableSvelteRuntimeProps,
): void {
  if (!decl.initializer || !isPropsRuneCall(decl.initializer, sf)) {
    return;
  }
  state.foundCall = true;
  if (!ts.isObjectBindingPattern(decl.name)) {
    // `const props = $props()` のような単一識別子受け取りは全プロパティ透過受取として扱う
    state.hasRest = true;
    return;
  }
  for (const el of decl.name.elements) {
    if (el.dotDotDotToken) {
      state.hasRest = true;
      continue;
    }
    const key = extractBindingPropertyKey(el, sf);
    if (key !== null) state.keys.add(key);
  }
}

function extractRuntimePropsFromSvelte(
  svelteSource: string,
  fileName: string,
): ParsedSvelteRuntimeProps {
  const scripts = extractInstanceScriptBodies(svelteSource);
  const state: MutableSvelteRuntimeProps = {
    foundCall: false,
    hasRest: false,
    keys: new Set<string>(),
  };

  for (const scriptBody of scripts) {
    const sf = ts.createSourceFile(
      `${fileName}.ts`,
      scriptBody,
      ts.ScriptTarget.Latest,
      true,
    );
    for (const stmt of sf.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const decl of stmt.declarationList.declarations) {
        collectPropsFromDeclaration(decl, sf, state);
      }
    }
  }

  return state;
}

function resolveComponentSvelteRelPath(
  srcDir: string,
  spec: SvelteComponentExportSpec,
): string {
  if (spec.componentPath) {
    const normalized = spec.componentPath
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");
    if (!existsSync(path.resolve(srcDir, normalized))) {
      throw new Error(
        `公開コンポーネント "${spec.name}" のファイル src/${normalized} が見つかりません。`,
      );
    }
    return normalized;
  }

  const standardRel = `components/${spec.name}.svelte`;
  if (existsSync(path.resolve(srcDir, standardRel))) {
    return standardRel;
  }

  const matched = collectAllFilesRecursive(srcDir).filter(
    (rel) => path.posix.basename(rel) === `${spec.name}.svelte`,
  );
  if (matched.length === 1 && matched[0]) {
    return matched[0];
  }
  throw new Error(
    `公開コンポーネント "${spec.name}" に対応する .svelte ファイル (src/${standardRel}) が見つかりません。`,
  );
}

function collectDeclaredPropsViaTypeChecker(
  srcDir: string,
  propsSourceModule: string,
  specs: readonly SvelteComponentExportSpec[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const propsTsAbs = path.resolve(srcDir, `${propsSourceModule}.ts`);
  if (!existsSync(propsTsAbs)) {
    throw new Error(
      `公開 Props 正本モジュール src/${propsSourceModule}.ts が見つかりません。`,
    );
  }

  const allTsPaths = collectAllFilesRecursive(srcDir)
    .filter((rel) => rel.endsWith(".ts"))
    .map((rel) => path.resolve(srcDir, rel));

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    strict: true,
    skipLibCheck: true,
  };
  const program = ts.createProgram(allTsPaths, compilerOptions);
  const checker = program.getTypeChecker();
  const propsSf = program.getSourceFile(propsTsAbs);
  if (!propsSf) {
    throw new Error(
      `公開 Props 正本モジュール src/${propsSourceModule}.ts の AST 解析に失敗しました。`,
    );
  }

  const exportedDecls = new Map<string, ts.InterfaceDeclaration>();
  for (const stmt of propsSf.statements) {
    if (
      ts.isInterfaceDeclaration(stmt) &&
      stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      exportedDecls.set(stmt.name.text, stmt);
    }
  }

  const result = new Map<string, ReadonlySet<string>>();
  for (const spec of specs) {
    const decl = exportedDecls.get(spec.propsName);
    if (!decl) {
      throw new Error(
        `src/${propsSourceModule}.ts に公開 Props 型 "export interface ${spec.propsName}" が見つかりません。`,
      );
    }
    const ifaceType = checker.getTypeAtLocation(decl);
    const propNames = new Set<string>(
      checker.getPropertiesOfType(ifaceType).map((sym) => sym.getName()),
    );
    result.set(spec.propsName, propNames);
  }
  return result;
}

function assertCamelCaseEventPropName(
  propName: string,
  ownerLabel: string,
  allowedLowercase: ReadonlySet<string>,
): void {
  if (/^on[a-z]/.test(propName) && !allowedLowercase.has(propName)) {
    throw new Error(
      `[${ownerLabel}] イベントコールバック Prop "${propName}" は camelCase（例: onClick / onChange / onInput）に統一してください。`,
    );
  }
}

/**
 * 公開 `<Component>Props`（`extends` 継承含む）と対象 `.svelte` の `$props()` 分割代入の 1:1
 * 整合性（死蔵 Prop・未定義 Prop）およびイベントコールバック Prop 名の camelCase 規約を検証する
 */
export function verifySvelteComponentProps(
  params: VerifySvelteComponentPropsParams,
): void {
  const { srcDir, propsSourceModule, componentSpecs, guardOptions } = params;
  if (componentSpecs.length === 0) return;

  const allowedLowercase = new Set<string>(
    guardOptions?.allowedLowercaseOnProps ?? [],
  );
  const propsByTypeName = collectDeclaredPropsViaTypeChecker(
    srcDir,
    propsSourceModule,
    componentSpecs,
  );

  for (const spec of componentSpecs) {
    const declaredProps = propsByTypeName.get(spec.propsName) ?? new Set();
    for (const declared of declaredProps) {
      assertCamelCaseEventPropName(declared, spec.propsName, allowedLowercase);
    }

    const svelteRel = resolveComponentSvelteRelPath(srcDir, spec);
    const svelteSource = readFileSync(path.resolve(srcDir, svelteRel), "utf8");
    const runtime = extractRuntimePropsFromSvelte(svelteSource, svelteRel);

    for (const used of runtime.keys) {
      assertCamelCaseEventPropName(used, `src/${svelteRel}`, allowedLowercase);
      if (!declaredProps.has(used)) {
        throw new Error(
          `[src/${svelteRel}] $props() の "${used}" が公開型 ${spec.propsName} に定義されていません（型未定義 Prop）。`,
        );
      }
    }

    if (!runtime.hasRest) {
      for (const declared of declaredProps) {
        if (!runtime.keys.has(declared)) {
          throw new Error(
            `[src/${svelteRel}] ${spec.propsName} に定義された Prop "${declared}" が $props() 分割代入で受け取られていません（死蔵 Prop）。`,
          );
        }
      }
    }
  }
}

function assertSingleSourceComponentProps(
  outDir: string,
  propsSourceModule: string,
  specs: readonly SvelteComponentExportSpec[],
): void {
  const propsDtsPath = path.resolve(outDir, `${propsSourceModule}.d.ts`);
  const content = readFileSync(propsDtsPath, "utf8");
  for (const spec of specs) {
    const pattern = new RegExp(`export\\s+interface\\s+${spec.propsName}\\b`);
    if (!pattern.test(content)) {
      throw new Error(
        `${propsSourceModule}.d.ts に公開 Props 型 "${spec.propsName}" が見つかりません。`,
      );
    }
  }
}

function buildComponentDts(
  spec: SvelteComponentExportSpec,
  propsSourceModule: string,
): string {
  const extraImports = spec.extraComponentTypeImports?.length
    ? `import type { ${spec.extraComponentTypeImports.join(", ")} } from "../core/types.js";\n`
    : "";
  const componentType = spec.exportsType
    ? `Component<${spec.propsName}, ${spec.exportsType}>`
    : `Component<${spec.propsName}>`;
  const doc = spec.description ? `/** ${spec.description} */\n` : "";
  return `import type { Component } from "svelte";
${extraImports}import type { ${spec.propsName} } from "../${propsSourceModule}.js";

export type { ${spec.propsName} };

${doc}declare const ${spec.name}: ${componentType};
export default ${spec.name};
`;
}

function buildSvelteEntryDts(
  config: SvelteLibraryExportsConfig,
  propsSourceModule: string,
): string {
  const extraImports = config.svelteEntryExtraTypeImports?.length
    ? `import type { ${config.svelteEntryExtraTypeImports.join(", ")} } from "./core/types.js";\n`
    : "";
  const propsNames = config.componentSpecs.map((s) => s.propsName).join(", ");
  const componentDecls = config.componentSpecs
    .map((s) => {
      const componentType = s.exportsType
        ? `Component<${s.propsName}, ${s.exportsType}>`
        : `Component<${s.propsName}>`;
      const doc = s.description ? `/** ${s.description} */\n` : "";
      return `${doc}export declare const ${s.name}: ${componentType};`;
    })
    .join("\n\n");
  const extraSection = config.svelteEntryExtraDts?.trim()
    ? `\n\n${config.svelteEntryExtraDts.trim()}`
    : "";

  return `import type { Component } from "svelte";
${extraImports}import type { ${propsNames} } from "./${propsSourceModule}.js";

export type { ${propsNames} };

${componentDecls}${extraSection}
`;
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function rewriteRelativeTsExtensions(code: string): string {
  return code
    .replace(/(from\s+["']\.[^"']+)\.svelte\.ts(["'])/g, "$1.svelte.js$2")
    .replace(/(from\s+["']\.[^"']+)\.ts(["'])/g, "$1.js$2")
    .replace(
      /(import\s*\(\s*["']\.[^"']+)\.svelte\.ts(["']\s*\))/g,
      "$1.svelte.js$2",
    )
    .replace(/(import\s*\(\s*["']\.[^"']+)\.ts(["']\s*\))/g, "$1.js$2");
}

function transpileTypeScriptToJs(source: string, fileName: string): string {
  try {
    const js = tsTranspiler.transformSync(source);
    return rewriteRelativeTsExtensions(js.replace(/\r\n/g, "\n"));
  } catch (err) {
    throw new Error(
      `${fileName} のトランスパイルに失敗しました: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function extractErrorBaseMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : JSON.stringify(err);
}

function formatSvelteCompileError(err: unknown): string {
  const baseMsg = extractErrorBaseMessage(err);
  if (err && typeof err === "object" && "frame" in err) {
    const frame = (err as { frame?: unknown }).frame;
    if (typeof frame === "string" && frame.length > 0) {
      return `${baseMsg}\n${frame}`;
    }
  }
  return baseMsg;
}

function stripTsFromSvelteComponent(
  source: string,
  fileName: string,
  compiler: SvelteCompilerLike,
): string {
  const normalized = source.replace(/\r\n/g, "\n");
  const scriptPattern =
    /<script(\s[^>]*?\blang=["']ts["'][^>]*)>([\s\S]*?)<\/script>/g;

  const scriptStripped = normalized.replace(
    scriptPattern,
    (_fullMatch, rawAttrs: string, scriptBody: string) => {
      const cleanedAttrs = rawAttrs
        .replace(/\s*\blang=["']ts["']/g, "")
        .trimEnd();
      const jsBody = transpileTypeScriptToJs(scriptBody, `${fileName}.ts`);
      return `<script${cleanedAttrs}>\n${jsBody.trimEnd()}\n</script>`;
    },
  );
  const transformed = stripTsFromSvelteSnippets(scriptStripped, fileName);

  try {
    compiler.compile(transformed, {
      filename: fileName,
      generate: "client",
    });
  } catch (err) {
    throw new Error(
      `${fileName} の Svelte コンパイルに失敗しました:\n${formatSvelteCompileError(err)}`,
    );
  }

  return transformed;
}

function collectLibraryFiles(
  srcDir: string,
  excludedFiles: ReadonlySet<string>,
  copyCssFiles: boolean,
  currentDir: string = srcDir,
): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const absPath = path.join(currentDir, entry.name);
    const relPosix = toPosix(path.relative(srcDir, absPath));
    if (entry.isDirectory()) {
      results.push(
        ...collectLibraryFiles(srcDir, excludedFiles, copyCssFiles, absPath),
      );
      continue;
    }
    if (excludedFiles.has(relPosix)) {
      continue;
    }
    if (
      relPosix.endsWith(".ts") ||
      relPosix.endsWith(".svelte") ||
      (copyCssFiles && relPosix.endsWith(".css"))
    ) {
      results.push(relPosix);
    }
  }
  return results.sort();
}

function collectAllFilesRecursive(
  baseDir: string,
  currentDir: string = baseDir,
): string[] {
  const results: string[] = [];
  if (!existsSync(currentDir)) return results;
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectAllFilesRecursive(baseDir, absPath));
    } else {
      results.push(toPosix(path.relative(baseDir, absPath)));
    }
  }
  return results.sort();
}

function emitDeclarationFiles(params: {
  rootDir: string;
  srcDir: string;
  tsRelPaths: readonly string[];
  stageDir: string;
  outDir: string;
  config: SvelteLibraryExportsConfig;
  propsSourceModule: string;
}): void {
  const { srcDir, tsRelPaths, stageDir, outDir, config, propsSourceModule } =
    params;
  const dtsSrcDir = path.join(stageDir, "src-dts");
  const dtsOutDir = path.join(stageDir, "dts-out");
  mkdirSync(dtsSrcDir, { recursive: true });
  mkdirSync(dtsOutDir, { recursive: true });

  const programFiles: string[] = [];
  for (const rel of tsRelPaths) {
    const dest = path.resolve(dtsSrcDir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(
      dest,
      readFileSync(path.resolve(srcDir, rel), "utf8"),
      "utf8",
    );
    programFiles.push(dest);
  }

  const ambientDest = path.resolve(dtsSrcDir, "__virtual_ambient.d.ts");
  writeFileSync(
    ambientDest,
    config.virtualAmbientDts ?? DEFAULT_SVELTE_VIRTUAL_AMBIENT_DTS,
    "utf8",
  );
  programFiles.push(ambientDest);

  const virtualComponentDir = path.resolve(dtsSrcDir, "components");
  mkdirSync(virtualComponentDir, { recursive: true });
  const virtualFileNames = new Set<string>();
  for (const spec of config.componentSpecs) {
    const name = `${spec.name}.d.svelte.ts`;
    virtualFileNames.add(`components/${spec.name}.d.svelte.d.ts`);
    const vPath = path.resolve(virtualComponentDir, name);
    writeFileSync(vPath, buildComponentDts(spec, propsSourceModule), "utf8");
    programFiles.push(vPath);
  }

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    allowImportingTsExtensions: true,
    allowArbitraryExtensions: true,
    verbatimModuleSyntax: true,
    strict: true,
    skipLibCheck: true,
    declaration: true,
    emitDeclarationOnly: true,
    removeComments: false,
    rootDir: dtsSrcDir,
    outDir: dtsOutDir,
  };

  const program = ts.createProgram(programFiles, compilerOptions);
  const emitResult = program.emit(undefined, undefined, undefined, true);
  const diagnostics = [
    ...ts.getPreEmitDiagnostics(program),
    ...emitResult.diagnostics,
  ];
  if (diagnostics.length > 0) {
    const formatted = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (f) => f,
      getCurrentDirectory: () => params.rootDir,
      getNewLine: () => "\n",
    });
    throw new Error(`型定義 (.d.ts) の生成に失敗しました:\n${formatted}`);
  }

  for (const rel of collectAllFilesRecursive(dtsOutDir)) {
    if (rel.startsWith("__virtual_") || virtualFileNames.has(rel)) {
      continue;
    }
    const content = readFileSync(path.resolve(dtsOutDir, rel), "utf8").replace(
      /\r\n/g,
      "\n",
    );
    const rewritten = rewriteRelativeTsExtensions(content);
    const destPath = path.resolve(outDir, rel);
    mkdirSync(path.dirname(destPath), { recursive: true });
    writeFileSync(destPath, rewritten, "utf8");
  }
}
