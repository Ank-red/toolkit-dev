/**
 * Svelte 5 / TypeScript ライブラリ向け共通 `dist/` パッケージビルダー
 * (`@ankred/toolkit-dev/svelteExports`)
 *
 * 外部ランタイム依存ゼロを維持するため `svelte/compiler` は直接 import せず、 呼び出し側パッケージから `compile` /
 * `compileModule` を注入する。
 *
 * 1. `.ts` -> `.js` + `.d.ts`（`Bun.Transpiler` + `tsc --emitDeclarationOnly`）
 * 2. `.svelte.ts` -> 純粋 JS + Runes の `.svelte.js` +
 *    `.svelte.d.ts`（`compileModule()` 検証付き）
 * 3. `.svelte` -> `<script>` から TS 除去済みの `.svelte` + `.svelte.d.ts` +
 *    `.d.svelte.ts`（`compile()` 検証付き）
 * 4. `svelte.d.ts` -> `.svelte` 解決非依存の純粋 TypeScript 型定義
 */

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** プレイグラウンド専用でライブラリ公開対象から除外する既定の `src/` 相対パス */
export const DEFAULT_SVELTE_EXPORT_EXCLUDED_FILES: ReadonlySet<string> =
  new Set(["main.ts", "App.svelte", "app.css", "app.d.ts"]);

/** `.d.ts` 生成時のみ使用する最小 Svelte 5 Runes / BeerCSS 仮想アンビエント宣言 */
export const DEFAULT_SVELTE_VIRTUAL_AMBIENT_DTS = `declare function $state<T>(initial: T): T;
declare function $bindable<T>(fallback?: T): T;
declare function $derived<T>(expression: T): T;
declare function $effect(fn: () => void | (() => void)): void;
declare function $props<T>(): T;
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

/** 公開 Svelte コンポーネントの型定義生成仕様 */
export interface SvelteComponentExportSpec {
  /** コンポーネント名（例: `"BarTitle"`） */
  readonly name: string;
  /** `propsSourceModule` 内の公開 Props インターフェース名（例: `"BarTitleProps"`） */
  readonly propsName: string;
  /** 生成する `.d.ts` に付与する JSDoc 説明 */
  readonly description?: string;
  /** `bind:this` で公開するコンポーネントインスタンスエクスポート型式（任意） */
  readonly exportsType?: string;
  /** `exportsType` 等で参照する `./core/types.js` 由来の追加型名一覧 */
  readonly extraComponentTypeImports?: readonly string[];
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
}

/** `buildSvelteLibraryExports` の実行オプション */
export interface BuildSvelteExportsOptions {
  /** `dist/` へ実際に書き出すか（既定: `true`） */
  readonly write?: boolean;
  /** 生成後に `bun fmt` で整形するか（既定: `true`） */
  readonly format?: boolean;
}

const tsTranspiler = new Bun.Transpiler({
  loader: "ts",
});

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

  // `tsc` 用の一時入力は `node_modules/.cache/`（親 `node_modules` を自然解決）、
  // 出力・`bun fmt` 領域は `tmpdir()`（`bun fmt` の `node_modules` 除外回避）へ分離する
  const cacheParent = path.resolve(root, "node_modules", ".cache");
  mkdirSync(cacheParent, { recursive: true });
  const stageDir = mkdtempSync(path.join(cacheParent, `${safeLabel}-dts-`));
  const outDir = mkdtempSync(path.join(tmpdir(), `${safeLabel}-exports-`));

  try {
    const libFiles = collectLibraryFiles(srcDir, excludedFiles, copyCssFiles);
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
          config.compiler,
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
          config.compiler.compileModule(jsOutput, {
            filename: outRel,
            generate: "client",
          });
        }

        writeFileSync(outPath, jsOutput, "utf8");
      }
    }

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

  const transformed = normalized.replace(
    scriptPattern,
    (_fullMatch, rawAttrs: string, scriptBody: string) => {
      const cleanedAttrs = rawAttrs
        .replace(/\s*\blang=["']ts["']/g, "")
        .trimEnd();
      const jsBody = transpileTypeScriptToJs(scriptBody, `${fileName}.ts`);
      return `<script${cleanedAttrs}>\n${jsBody.trimEnd()}\n</script>`;
    },
  );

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
  const {
    rootDir,
    srcDir,
    tsRelPaths,
    stageDir,
    outDir,
    config,
    propsSourceModule,
  } = params;
  const dtsSrcDir = path.join(stageDir, "src-dts");
  const dtsOutDir = path.join(stageDir, "dts-out");
  mkdirSync(dtsSrcDir, { recursive: true });
  mkdirSync(dtsOutDir, { recursive: true });

  for (const rel of tsRelPaths) {
    const dest = path.resolve(dtsSrcDir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(
      dest,
      readFileSync(path.resolve(srcDir, rel), "utf8"),
      "utf8",
    );
  }

  writeFileSync(
    path.resolve(dtsSrcDir, "__virtual_ambient.d.ts"),
    config.virtualAmbientDts ?? DEFAULT_SVELTE_VIRTUAL_AMBIENT_DTS,
    "utf8",
  );

  const virtualComponentDir = path.resolve(dtsSrcDir, "components");
  mkdirSync(virtualComponentDir, { recursive: true });
  const virtualFileNames = new Set<string>();
  for (const spec of config.componentSpecs) {
    const name = `${spec.name}.d.svelte.ts`;
    virtualFileNames.add(`components/${spec.name}.d.svelte.d.ts`);
    writeFileSync(
      path.resolve(virtualComponentDir, name),
      buildComponentDts(spec, propsSourceModule),
      "utf8",
    );
  }

  const tsconfigPath = path.join(stageDir, "tsconfig.dts.json");
  const tsconfig = {
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      lib: ["ESNext", "DOM", "DOM.Iterable"],
      allowImportingTsExtensions: true,
      allowArbitraryExtensions: true,
      verbatimModuleSyntax: true,
      strict: true,
      skipLibCheck: true,
      declaration: true,
      emitDeclarationOnly: true,
      rootDir: "./src-dts",
      outDir: "./dts-out",
    },
    include: ["./src-dts/**/*.ts"],
  };
  writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2), "utf8");

  const proc = Bun.spawnSync(
    ["bun", "--bun", "run", "tsc", "-p", tsconfigPath],
    {
      cwd: rootDir,
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  if (proc.exitCode !== 0) {
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(
      `型定義 (.d.ts) の生成に失敗しました:\n${[stdout, stderr].filter(Boolean).join("\n")}`,
    );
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
