/**
 * Bun 1.5 ネイティブ Linter (`bun lint`) 共通プロファイル・公開エントリ解決
 * (`@ankred/toolkit-dev/lintConfig`)
 *
 * Bun 標準の Oxlint + Type-Aware エンジンへ渡す厳格設定 JSON と
 * 生成物除外パターン、`package.json#exports` 由来の公開エントリポイント一覧を構築する。
 */

import { existsSync } from "node:fs";
import path from "node:path";
import type { LintConfig } from "./config.ts";

/** `bun lint` 実行時に既定で除外するビルド成果物・キャッシュパターン */
export const DEFAULT_BUN_LINT_IGNORE_PATTERNS: readonly string[] = [
  "node_modules/**",
  "target/**",
  "dist/**",
  "dist-*/**",
  "public/**",
  "resources/**",
  "src-tauri/resources/**",
  "src-tauri/target/**",
  "build/**",
  ".svelte-kit/**",
  ".svelte-check/**",
  ".astro/**",
  ".wrangler/**",
  ".worktrees/**",
  "context/**",
];

const STATIC_STRICT_BUN_LINT_RULES: Readonly<Record<string, unknown>> = {
  "no-alert": "error",
  "no-debugger": "error",
  "no-eval": "error",
  "no-var": "error",
  "no-control-regex": "off",
  "no-nested-ternary": "error",
  "no-unneeded-ternary": "error",
  "no-sequences": "error",
  "no-else-return": "error",
  "no-async-promise-executor": "error",
  "no-constant-binary-expression": "error",
  "no-constructor-return": "error",
  "no-promise-executor-return": "error",
  "no-self-compare": "error",
  "no-unmodified-loop-condition": "error",
  "no-unreachable-loop": "error",
  "default-case-last": "error",
  "prefer-const": "error",
  eqeqeq: ["error", "smart"],
  "import/first": "error",
  "import/no-duplicates": "error",
  "import/extensions": ["error", "ignorePackages", { checkTypeImports: true }],
  "import/consistent-type-specifier-style": ["error", "prefer-top-level"],
  "import/no-cycle": "error",
  "typescript/no-explicit-any": "error",
  "typescript/no-unnecessary-type-assertion": "error",
  "typescript/no-extraneous-class": "error",
  "typescript/class-methods-use-this": [
    "error",
    {
      ignoreOverrideMethods: true,
      ignoreClassesThatImplementAnInterface: "public-fields",
    },
  ],
  "typescript/ban-ts-comment": ["error", { minimumDescriptionLength: 6 }],
  "typescript/consistent-type-imports": [
    "error",
    {
      prefer: "type-imports",
      fixStyle: "separate-type-imports",
      disallowTypeAnnotations: false,
    },
  ],
  "typescript/consistent-type-exports": [
    "error",
    { fixMixedExportsWithInlineTypeSpecifier: false },
  ],
  "typescript/await-thenable": "error",
  "typescript/no-floating-promises": "error",
  "typescript/no-misused-promises": [
    "error",
    { checksVoidReturn: { arguments: false, attributes: false } },
  ],
  "typescript/no-import-type-side-effects": "error",
  "typescript/no-meaningless-void-operator": "error",
  "typescript/no-duplicate-type-constituents": "error",
  "typescript/no-redundant-type-constituents": "error",
  "typescript/only-throw-error": "error",
  "typescript/require-array-sort-compare": "error",
  "typescript/switch-exhaustiveness-check": "error",
  "typescript/use-unknown-in-catch-callback-variable": "error",
  "promise/no-return-in-finally": "error",
  "promise/no-multiple-resolved": "error",
  "promise/valid-params": "error",
  "oxc/no-barrel-file": "error",
  "oxc/bad-comparison-sequence": "error",
  "oxc/const-comparisons": "error",
  "oxc/double-comparisons": "error",
  "oxc/erasing-op": "error",
  "oxc/missing-throw": "error",
  "oxc/uninvoked-array-callback": "error",
  "unicorn/no-static-only-class": "error",
  "unicorn/prefer-node-protocol": "error",
};

/** `buildBunLintConfig` の入力オプション */
export interface BuildBunLintConfigOptions {
  /** プロジェクト固有の `toolkitDev.lint` 設定 */
  readonly lint?: LintConfig;
  /** パッケージ公開窓口として再エクスポートを許可する相対ファイルパス一覧 */
  readonly publicEntryFiles?: readonly string[];
  /** `.svelte` から抽出された仮想 `.ts` ファイルの glob / パス一覧 */
  readonly svelteExtractedFiles?: readonly string[];
  /** 複数 `<script>`（`module` + インスタンス）を持つ抽出仮想 `.ts` ファイル一覧 */
  readonly multiScriptSvelteExtractedFiles?: readonly string[];
}

function collectExportTargetStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectExportTargetStrings(item, out);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      collectExportTargetStrings(nested, out);
    }
  }
}

function mapDistTargetToSourceCandidates(normalizedTarget: string): string[] {
  if (!normalizedTarget.startsWith("dist/")) {
    return [normalizedTarget];
  }
  const insideDist = normalizedTarget.slice("dist/".length);
  const stem = insideDist
    .replace(/\.d\.ts$/, "")
    .replace(/\.(?:[cm]?js|svelte)$/, "");
  if (!stem) return [];
  return [`src/${stem}.ts`, `src/${stem}.svelte.ts`, `${stem}.ts`];
}

/** `package.json` の `main` / `module` / `exports` から、パッケージ公開窓口となるソース相対パス一覧を解決する */
export function resolvePublicEntrySourceFiles(
  rootDir: string,
  pkg: Record<string, unknown> | null,
): string[] {
  if (!pkg) return [];
  const rawTargets: string[] = [];
  const mainVal = pkg["main"];
  const moduleVal = pkg["module"];
  const exportsVal = pkg["exports"];
  if (typeof mainVal === "string") rawTargets.push(mainVal);
  if (typeof moduleVal === "string") rawTargets.push(moduleVal);
  if (exportsVal !== undefined) {
    collectExportTargetStrings(exportsVal, rawTargets);
  }
  if (rawTargets.length === 0) return [];

  const resolved = new Set<string>();
  for (const raw of rawTargets) {
    const clean = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!clean || clean.includes("*")) continue;
    for (const candidate of mapDistTargetToSourceCandidates(clean)) {
      if (
        /\.(?:[cm]?[jt]sx?)$/.test(candidate) &&
        !candidate.endsWith(".d.ts") &&
        existsSync(path.join(rootDir, candidate))
      ) {
        resolved.add(candidate);
      }
    }
  }

  return [...resolved].sort();
}

/** `bun lint --ignore-pattern` に渡す除外パターン配列を解決する */
export function resolveBunLintIgnorePatterns(lint?: LintConfig): string[] {
  const merged = new Set<string>([
    ...DEFAULT_BUN_LINT_IGNORE_PATTERNS,
    ...(lint?.ignorePatterns ?? []),
  ]);
  return [...merged];
}

/** Bun 1.5 `bun lint -c <config.json>` 用の共通ルール設定オブジェクトを生成する */
export function buildBunLintConfig(
  options: BuildBunLintConfigOptions = {},
): Record<string, unknown> {
  const lint = options.lint;
  const maxFunctionLines = lint?.maxFunctionLines ?? 140;
  const maxDepth = lint?.maxDepth ?? 4;
  const maxParams = lint?.maxParams ?? 4;
  const maxComplexity = lint?.maxComplexity ?? 20;
  const publicEntries =
    options.publicEntryFiles && options.publicEntryFiles.length > 0
      ? [...options.publicEntryFiles]
      : ["index.ts", "src/index.ts"];

  const rules: Record<string, unknown> = {
    ...STATIC_STRICT_BUN_LINT_RULES,
    "max-depth": ["error", { max: maxDepth }],
    "max-lines-per-function": [
      "error",
      { max: maxFunctionLines, skipBlankLines: true, skipComments: true },
    ],
    complexity: ["error", { max: maxComplexity }],
    "typescript/max-params": ["error", { max: maxParams }],
    ...lint?.rules,
  };

  const overrides: Array<Record<string, unknown>> = [
    {
      files: publicEntries,
      rules: {
        "oxc/no-barrel-file": "off",
      },
    },
    {
      files: ["*.config.ts", "*.config.mjs", "*.config.js"],
      rules: {
        "max-lines-per-function": "off",
      },
    },
    {
      files: ["tests/**/*.ts", "**/*.test.ts", "**/*.spec.ts"],
      rules: {
        "max-lines-per-function": "off",
        complexity: "off",
        "max-depth": ["error", { max: Math.max(5, maxDepth + 1) }],
        "typescript/max-params": "off",
        "typescript/no-base-to-string": "off",
        "typescript/no-extraneous-class": "off",
        "typescript/class-methods-use-this": "off",
        "unicorn/no-useless-spread": "off",
        "vitest/no-focused-tests": "error",
        "vitest/no-identical-title": "error",
        "vitest/valid-expect": "error",
      },
    },
  ];

  if (options.svelteExtractedFiles && options.svelteExtractedFiles.length > 0) {
    overrides.push({
      files: [...options.svelteExtractedFiles],
      rules: {
        "no-unused-vars": "off",
        "typescript/no-unused-vars": "off",
        "prefer-const": "off",
        "oxc/no-barrel-file": "off",
      },
    });
  }

  if (
    options.multiScriptSvelteExtractedFiles &&
    options.multiScriptSvelteExtractedFiles.length > 0
  ) {
    overrides.push({
      files: [...options.multiScriptSvelteExtractedFiles],
      rules: {
        "import/first": "off",
      },
    });
  }

  return {
    plugins: ["typescript", "unicorn", "oxc", "import", "promise", "vitest"],
    rules,
    overrides,
  };
}
