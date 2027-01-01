import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateArchitectureMarkdown } from "../src/architecture.ts";
import { runCheck, runFmt } from "../src/check.ts";
import { listRepositoryFiles } from "../src/files.ts";
import {
  buildBunLintConfig,
  resolvePublicEntrySourceFiles,
} from "../src/lintConfig.ts";
import { withTempDir } from "../src/testing.ts";

describe("files: 機密パス除外付きリポジトリ構造一覧 (ank-files)", () => {
  test("レイヤー分類・公開宣言カウント・要約抽出を行い、.env や dist を自動除外する", async () => {
    await withTempDir("ank-files-test-", (dir) => {
      mkdirSync(path.join(dir, "src", "core"), { recursive: true });
      mkdirSync(path.join(dir, "dist"), { recursive: true });

      writeFileSync(path.join(dir, ".env"), "SECRET_KEY=abc\n", "utf8");
      writeFileSync(
        path.join(dir, "dist", "bundle.js"),
        "export const x = 1;\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "README.md"),
        "# サンプルプロジェクト\n\n本文です。\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src", "core", "engine.ts"),
        [
          "/** 経路計算エンジン */",
          "export interface RoutePoint { id: string; }",
          "export class RouteEngine {}",
        ].join("\n"),
        "utf8",
      );

      const all = listRepositoryFiles({ dir });
      expect(all.map((f) => f.relPath)).toEqual([
        "README.md",
        "src/core/engine.ts",
      ]);

      const coreOnly = listRepositoryFiles({ dir, layer: "src/core" });
      expect(coreOnly).toHaveLength(1);
      expect(coreOnly[0]?.exportsCount).toBe(2);
      expect(coreOnly[0]?.summary).toBe("経路計算エンジン");
    });
  });
});

describe("lintConfig & check/fmt: スタック自動検出とコマンド構築", () => {
  test("package.json#exports から dist 対応の公開ソースエントリを解決し、バレル例外を設定する", async () => {
    await withTempDir("ank-lint-cfg-", (dir) => {
      mkdirSync(path.join(dir, "src", "core"), { recursive: true });
      writeFileSync(path.join(dir, "src", "index.ts"), "export {};\n", "utf8");
      writeFileSync(
        path.join(dir, "src", "core", "index.ts"),
        "export {};\n",
        "utf8",
      );
      writeFileSync(path.join(dir, "src", "svelte.ts"), "export {};\n", "utf8");

      const pkg = {
        name: "@ankred/demo-lib",
        exports: {
          ".": { default: "./dist/index.js", types: "./dist/index.d.ts" },
          "./core": { default: "./dist/core/index.js" },
          "./svelte": "./dist/svelte.js",
        },
      };
      const entries = resolvePublicEntrySourceFiles(dir, pkg);
      expect(entries).toEqual([
        "src/core/index.ts",
        "src/index.ts",
        "src/svelte.ts",
      ]);

      const lintCfg = buildBunLintConfig({
        lint: { maxFunctionLines: 100 },
        publicEntryFiles: entries,
      });
      expect(lintCfg["plugins"]).toEqual([
        "typescript",
        "unicorn",
        "oxc",
        "import",
        "promise",
        "vitest",
      ]);
      const rules = lintCfg["rules"] as Record<string, unknown>;
      expect(rules["complexity"]).toEqual(["error", { max: 20 }]);
      expect(rules["no-nested-ternary"]).toBe("error");
      expect(rules["no-else-return"]).toBe("error");
      expect(rules["typescript/no-unnecessary-type-assertion"]).toBe("error");
      expect(rules["typescript/no-extraneous-class"]).toBe("error");
      expect(rules["typescript/no-import-type-side-effects"]).toBe("error");
      expect(rules["typescript/require-array-sort-compare"]).toBe("error");
      expect(rules["unicorn/prefer-node-protocol"]).toBe("error");
      expect(rules["import/extensions"]).toEqual([
        "error",
        "ignorePackages",
        { checkTypeImports: true },
      ]);
      expect(rules["typescript/class-methods-use-this"]).toEqual([
        "error",
        {
          ignoreOverrideMethods: true,
          ignoreClassesThatImplementAnInterface: "public-fields",
        },
      ]);
      const overrides = lintCfg["overrides"] as Array<{
        files: string[];
        rules: Record<string, unknown>;
      }>;
      const testOverride = overrides.find((o) =>
        o.files.includes("tests/**/*.ts"),
      );
      expect(testOverride?.rules["typescript/no-base-to-string"]).toBe("off");
      expect(testOverride?.rules["typescript/class-methods-use-this"]).toBe(
        "off",
      );
      expect(testOverride?.rules["unicorn/no-useless-spread"]).toBe("off");
    });
  });

  const VALID_TEST_TSCONFIG = JSON.stringify({
    compilerOptions: {
      erasableSyntaxOnly: true,
      forceConsistentCasingInFileNames: true,
      moduleDetection: "force",
      noImplicitOverride: true,
      noPropertyAccessFromIndexSignature: true,
      noUncheckedIndexedAccess: true,
      noUncheckedSideEffectImports: true,
      noUnusedLocals: true,
      noUnusedParameters: true,
      strict: true,
      verbatimModuleSyntax: true,
    },
  });

  test("runCheck が Astro プロジェクトで astro-check と既定の svelteCompilerWarnings を適用する", async () => {
    await withTempDir("ank-check-astro-", (dir) => {
      mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFileSync(path.join(dir, "AGENTS.md"), "# AGENTS\n", "utf8");
      writeFileSync(path.join(dir, "README.md"), "# Demo\n", "utf8");
      writeFileSync(
        path.join(dir, "LICENSE"),
        "GNU GENERAL PUBLIC LICENSE\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "tsconfig.json"),
        `${VALID_TEST_TSCONFIG}\n`,
        "utf8",
      );
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "demo-astro-app",
          version: "1.0.0",
          license: "GPL-3.0-only",
          scripts: { check: "ank-check" },
          devDependencies: {
            "@astrojs/check": "^0.9.12",
            "svelte-check": "^4.8.0",
          },
        }),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src", "index.ts"),
        "/** 値 */\nexport const v = 1;\n",
        "utf8",
      );
      generateArchitectureMarkdown({ dir });

      const recordedCmds: string[][] = [];
      const runner = (cmd: string[]) => {
        recordedCmds.push(cmd);
        return { exitCode: 0, stdout: "", stderr: "" };
      };

      const res = runCheck({ dir, runCommand: runner });
      expect(res.executedSteps).toEqual([
        "astro-check",
        "svelte-check",
        "bun-check",
        "bun-lint",
        "sort-check",
        "bun-fmt-check",
        "ank-verify",
      ]);
      expect(recordedCmds[0]).toEqual(["bun", "--bun", "astro", "check"]);
      expect(recordedCmds[1]).toContain("--compiler-warnings");
      expect(recordedCmds[1]).toContain(
        "class_directive_deprecated:ignore,const_tag_deprecated:ignore",
      );
    });
  });

  test("runCheck と runFmt がプロジェクト構成に応じたステップを順序通り実行する", async () => {
    await withTempDir("ank-check-di-", (dir) => {
      mkdirSync(path.join(dir, "src", "core"), { recursive: true });
      mkdirSync(path.join(dir, "src-tauri", "src"), { recursive: true });
      writeFileSync(path.join(dir, "AGENTS.md"), "# AGENTS\n", "utf8");
      writeFileSync(path.join(dir, "README.md"), "# Demo\n", "utf8");
      writeFileSync(
        path.join(dir, "LICENSE"),
        "GNU GENERAL PUBLIC LICENSE\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "tsconfig.json"),
        `${VALID_TEST_TSCONFIG}\n`,
        "utf8",
      );
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "demo-tauri-app",
          version: "1.0.0",
          license: "GPL-3.0-only",
          scripts: {
            "build:exports": "bun run ./scripts/build.ts",
            check:
              'bun --bun svelte-check --compiler-warnings "state_referenced_locally:ignore"',
          },
          devDependencies: {
            "svelte-check": "^4.8.0",
            "@typescript/native": "npm:typescript@~7.0.0",
            knip: "^6.0.0",
          },
        }),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src-tauri", "rustfmt.toml"),
        'edition = "2024"\nstyle_edition = "2024"\nnewline_style = "Unix"\n',
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src-tauri", "clippy.toml"),
        "allow-unwrap-in-tests = true\nallow-expect-in-tests = true\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src-tauri", "Cargo.toml"),
        [
          "[package]",
          'name = "demo"',
          'version = "1.0.0"',
          'license = "GPL-3.0-only"',
          "publish = false",
          'edition = "2024"',
          'rust-version = "1.90"',
          "",
          "[lints.rust]",
          'unsafe_code = "deny"',
          'unsafe_op_in_unsafe_fn = "deny"',
          "",
          "[lints.clippy]",
          'pedantic = { level = "warn", priority = -1 }',
          'dbg_macro = "deny"',
          'expect_used = "deny"',
          'todo = "deny"',
          'unimplemented = "deny"',
          'unwrap_used = "deny"',
          'cognitive_complexity = "warn"',
          'undocumented_unsafe_blocks = "warn"',
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src", "core", "math.ts"),
        "/** 加算 */\nexport function add(a: number, b: number): number { return a + b; }\n",
        "utf8",
      );

      const recordedCmds: string[][] = [];
      const runner = (cmd: string[]) => {
        recordedCmds.push(cmd);
        return { exitCode: 0, stdout: "", stderr: "" };
      };

      const fmtRes = runFmt({ dir, runCommand: runner });
      expect(fmtRes.executedSteps).toEqual([
        "sort",
        "bun-fmt",
        "build:exports",
        "cargo-fmt:src-tauri/Cargo.toml",
        "ank-architecture",
      ]);
      expect(existsSync(path.join(dir, "README", "ARCHITECTURE.md"))).toBe(
        true,
      );

      recordedCmds.length = 0;
      const checkRes = runCheck({ dir, runCommand: runner });
      expect(checkRes.executedSteps).toEqual([
        "svelte-check",
        "bun-check",
        "bun-lint",
        "knip",
        "sort-check",
        "bun-fmt-check",
        "ank-verify",
        "cargo-fmt:src-tauri/Cargo.toml",
        "cargo-clippy:src-tauri/Cargo.toml",
      ]);
      expect(recordedCmds[0]).toContain("--tsgo");
      expect(recordedCmds[0]).toContain("state_referenced_locally:ignore");
    });
  });
});
