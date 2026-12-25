import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { withTempDir } from "../src/testing.ts";
import { verifyRepository } from "../src/verify.ts";

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(rootDir, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
}

function makeBaseValidApp(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    "AGENTS.md": "# AGENTS\n",
    "README.md": "# App\n",
    LICENSE: "GNU GENERAL PUBLIC LICENSE\nVersion 3\n",
    "package.json": JSON.stringify(
      {
        name: "sample-app",
        version: "1.0.0",
        license: "GPL-3.0-only",
        dependencies: { beercss: "^5.0.0" },
      },
      null,
      2,
    ),
    "vite.config.ts":
      'import { beerCssFontSanitizerPlugin } from "@ankred/toolkit-ui/vite";\nexport default { plugins: [beerCssFontSanitizerPlugin()] };\n',
    "index.html":
      '<!doctype html><html><head><title>App</title></head><body><script type="module" src="/src/main.ts"></script></body></html>\n',
    "src/main.ts":
      'import { mount } from "svelte";\nimport App from "./App.svelte";\nmount(App, { target: document.body });\n',
    "src/app.css":
      ":focus-visible { outline: 2px solid; }\n@media (prefers-reduced-motion: reduce) {}\n",
    "src/core/model.ts":
      "/** モデル */\nexport interface Item { id: string; }\n",
    "src/states/appState.svelte.ts":
      'import type { Item } from "../core/model.ts";\n/** 状態 */\nexport function createState(): Item { return { id: "1" }; }\n',
    "src/components/BarTop.svelte":
      '<script lang="ts">\nimport { createState } from "../states/appState.svelte.ts";\nvoid createState;\n</script>\n<h1>Title</h1><h2>Sub</h2>\n',
    "src/views/Home.svelte":
      '<script lang="ts">\nimport BarTop from "../components/BarTop.svelte";\n</script>\n<BarTop />\n',
    "tests/sample.test.ts":
      'import { test } from "bun:test";\ntest("ok", () => {});\n',
    ...overrides,
  };
}

describe("verify: リポジトリ規約・構造機械検証", () => {
  test("規約準拠のリポジトリは違反 0 件で合格する", async () => {
    await withTempDir("ank-verify-ok-", (dir) => {
      writeFiles(dir, makeBaseValidApp());
      const result = verifyRepository({ dir });
      expect(result.violations).toEqual([]);
      expect(result.executedRules.length).toBeGreaterThanOrEqual(8);
    });
  });

  test("必須/禁止ドキュメント・ライセンス不整合・Tauri バージョン不一致を検出する", async () => {
    await withTempDir("ank-verify-doc-lic-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "CLAUDE.md": "# dup\n",
          "context_dump.md": "# stray\n",
          LICENSE: "All Rights Reserved\n",
          "package.json": JSON.stringify({
            name: "priv-app",
            version: "1.2.0",
            license: "UNLICENSED",
            private: false,
          }),
          "src-tauri/Cargo.toml":
            '[package]\nname = "priv-app"\nversion = "1.0.0"\nlicense = "GPL-3.0-only"\n',
        }),
      );
      const result = verifyRepository({ dir });
      const rules = result.violations.map((v) => v.rule);
      expect(rules).toContain("repo-docs");
      expect(rules).toContain("license-consistency");
      expect(
        result.violations.some((v) => v.message.includes("CLAUDE.md")),
      ).toBe(true);
      expect(
        result.violations.some((v) => v.message.includes("context*.md")),
      ).toBe(true);
      expect(result.violations.some((v) => v.message.includes("private"))).toBe(
        true,
      );
      expect(
        result.violations.some((v) => v.message.includes("バージョン不一致")),
      ).toBe(true);
      expect(
        result.violations.some((v) => v.message.includes("ライセンス不一致")),
      ).toBe(true);
    });
  });

  test("曖昧ファイル名・src 内テスト・層方向逆流・非 runes states ファイルを検出する", async () => {
    await withTempDir("ank-verify-layer-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "src/core/utils.ts": "export const x = 1;\n",
          "src/core/inline.test.ts": "export const t = 1;\n",
          "src/core/badImport.ts":
            'import BarTop from "../components/BarTop.svelte";\nexport const ref = BarTop;\n',
          "src/states/plainHelper.ts": "export const h = 1;\n",
        }),
      );
      const result = verifyRepository({ dir });
      expect(
        result.violations.some(
          (v) => v.rule === "file-hygiene" && v.file.endsWith("utils.ts"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) => v.rule === "file-hygiene" && v.file.endsWith("inline.test.ts"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "layer-direction" && v.file.endsWith("badImport.ts"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "layer-direction" && v.file.endsWith("plainHelper.ts"),
        ),
      ).toBe(true);
    });
  });

  test("div#app・外部フォント CDN・サニタイザ未適用・見出し飛び越し・ネイティブ alert を検出する", async () => {
    await withTempDir("ank-verify-web-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "index.html":
            '<html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter" /></head><body><div id="app"></div></body></html>',
          "src/main.ts": "console.log('no mount target');\n",
          "vite.config.ts": "export default { plugins: [] };\n",
          "src/app.css": "body { color: inherit; }\n",
          "src/views/Home.svelte":
            '<script lang="ts">\n// confirm("commented out")\nfunction boom() { window.alert("ng"); }\nvoid boom;\n</script>\n<h1>Top</h1><h3>Skip</h3>\n',
        }),
      );
      const result = verifyRepository({ dir });
      expect(
        result.violations.some(
          (v) => v.rule === "web-entry" && v.file === "index.html",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) => v.rule === "web-entry" && v.file === "src/main.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) => v.rule === "no-external-font-cdn" && v.file === "index.html",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "no-external-font-cdn" && v.file === "vite.config.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "svelte-a11y-hygiene" &&
            v.message.includes("見出し階層"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "svelte-a11y-hygiene" &&
            v.message.includes("window.alert("),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "svelte-a11y-hygiene" &&
            v.message.includes(":focus-visible"),
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "svelte-a11y-hygiene" &&
            v.message.includes("prefers-reduced-motion"),
        ),
      ).toBe(true);
    });
  });

  test("正規表現リテラル内の cdn\\.jsdelivr\\.net には誤爆しない", async () => {
    await withTempDir("ank-verify-regex-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "src/core/sanitizer.ts":
            "/** サニタイザ */\nexport const RE = /cdn\\.jsdelivr\\.net/i;\n",
        }),
      );
      const result = verifyRepository({ dir });
      expect(
        result.violations.filter((v) => v.rule === "no-external-font-cdn"),
      ).toEqual([]);
    });
  });

  test("断片化ファイル名・内部バレル・State/Store混在・getOpsContext・op番号テスト・実装凍結テスト・旧規約パスを検出する", async () => {
    await withTempDir("ank-verify-nextgen-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "AGENTS.md": "# AGENTS\n- `../ankred-handler-one/COMMON_AGENTS.md`\n",
          "src/core/reconcilerHelpers.ts": "export const a = 1;\n",
          "src/core/reconcilerStepsEarly.ts": "export const b = 2;\n",
          "src/core/internalBarrel.ts":
            'export { a } from "./reconcilerHelpers.ts";\n',
          "src/components/CommonModal.svelte": "<div>modal</div>\n",
          "src/states/mapStore.svelte.ts":
            "export const mapStore = { ready: true };\n",
          "src/states/ledgerState.svelte.ts":
            "function getOpsContext() { return {}; }\nexport const s = getOpsContext();\n",
          "tests/op24Hardening.test.ts":
            'import { test } from "bun:test";\ntest("x", () => {});\n',
          "tests/sourceGrep.test.ts":
            'import { readFileSync } from "node:fs";\nconst code = readFileSync(new URL("../src/views/Home.svelte", import.meta.url), "utf8");\nvoid code;\n',
        }),
      );
      const result = verifyRepository({ dir });

      expect(
        result.violations.some(
          (v) => v.rule === "repo-docs" && v.file === "AGENTS.md",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "file-hygiene" &&
            v.file === "src/core/reconcilerHelpers.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "file-hygiene" &&
            v.file === "src/core/reconcilerStepsEarly.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "file-hygiene" &&
            v.file === "src/components/CommonModal.svelte",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "no-internal-barrel" &&
            v.file === "src/core/internalBarrel.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "state-hygiene" &&
            v.file === "src/states/mapStore.svelte.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "state-hygiene" &&
            v.file === "src/states/ledgerState.svelte.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "test-hygiene" &&
            v.file === "tests/op24Hardening.test.ts",
        ),
      ).toBe(true);
      expect(
        result.violations.some(
          (v) =>
            v.rule === "test-hygiene" && v.file === "tests/sourceGrep.test.ts",
        ),
      ).toBe(true);
    });
  });

  test("既定では 800 行超の凝集ファイルを違反とせず、maxFileLines 明示設定時のみ検査する", async () => {
    await withTempDir("ank-verify-lines-", (dir) => {
      const bigBody = [
        "/** 凝集ドメインクラス */",
        "export class DomainEngine {",
        ...Array.from({ length: 820 }, (_, i) => `  // line ${i}`),
        "}",
      ].join("\n");
      writeFiles(
        dir,
        makeBaseValidApp({
          "src/core/domainEngine.ts": bigBody,
        }),
      );

      const defaultRes = verifyRepository({ dir });
      expect(defaultRes.violations).toEqual([]);

      const explicitRes = verifyRepository({ dir, maxFileLines: 800 });
      expect(
        explicitRes.violations.some(
          (v) =>
            v.rule === "architecture-metrics" &&
            v.file === "src/core/domainEngine.ts",
        ),
      ).toBe(true);
    });
  });

  test("テンプレート文字列内の export {} と後続の import ... from './...' をバレル再エクスポートと誤検知しない", async () => {
    await withTempDir("ank-verify-non-barrel-", (dir) => {
      writeFiles(
        dir,
        makeBaseValidApp({
          "src/core/peer.ts": "/** 補助値 */\nexport const PEER = 1;\n",
          "src/core/templateGen.ts": [
            "/** テンプレート生成 */",
            'import { PEER } from "./peer.ts";',
            "export function renderDts(): string {",
            "  return `declare global { interface Window { x?: number } }\\nexport {};\\n${PEER}`;",
            "}",
            "function buildImportLine(): string {",
            '  return `import { app } from "./app.ts";`;',
            "}",
            "export const SAMPLE = buildImportLine();",
          ].join("\n"),
        }),
      );

      const res = verifyRepository({ dir });
      expect(
        res.violations.filter((v) => v.rule === "no-internal-barrel"),
      ).toEqual([]);
    });
  });
});
