import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defaultRunCommand } from "../src/processRunner.ts";
import {
  extractSvelteTypeScriptForLint,
  runSvelteExtractedTypeAwareLint,
  runSvelteTemplateAstLint,
} from "../src/svelteLint.ts";
import { withTempDir } from "../src/testing.ts";

function findLineNumber(text: string, needle: string): number {
  const lines = text.split("\n");
  const idx = lines.findIndex((line) => line.includes(needle));
  return idx >= 0 ? idx + 1 : -1;
}

describe("svelteLint: <script lang='ts'> 抽出と行番号・テンプレート参照補完", () => {
  interface ExtractCase {
    readonly name: string;
    readonly source: string;
    readonly expectedScriptCount: number;
    readonly expectedLineChecks: ReadonlyArray<{
      readonly needle: string;
    }>;
    readonly expectedReferenced: readonly string[];
  }

  const cases: readonly ExtractCase[] = [
    {
      name: "<script module> と <script> が混在しても各ステートメントの行番号を元ファイルと 1:1 保持する",
      source: [
        '<script module lang="ts">',
        "  export interface ItemRow {",
        "    readonly id: string;",
        "  }",
        "  const MODULE_TAG = 'row';",
        "</script>",
        "",
        '<script lang="ts">',
        "  import Badge from './Badge.svelte';",
        "  const { label }: { label: string } = $props();",
        "  const upper = $derived(label.toUpperCase());",
        "  function formatTag(v: string): string {",
        "    return `${MODULE_TAG}:${v}`;",
        "  }",
        "</script>",
        "",
        '<div class="card">',
        "  <Badge />",
        "  <span>{formatTag(upper)}</span>",
        "</div>",
      ].join("\n"),
      expectedScriptCount: 2,
      expectedLineChecks: [
        { needle: "export interface ItemRow" },
        { needle: "const MODULE_TAG =" },
        { needle: "const { label }" },
        { needle: "const upper = $derived" },
        { needle: "function formatTag" },
      ],
      expectedReferenced: ["Badge", "upper", "formatTag"],
    },
    {
      name: "開始タグと同一行に書かれたコードでも列オフセットと行番号を崩さず抽出する",
      source: [
        "<h1>Header</h1>",
        '<script lang="ts">const count = $state(0);</script>',
        '<button type="button" onclick={() => count + 1}>{count}</button>',
      ].join("\n"),
      expectedScriptCount: 1,
      expectedLineChecks: [{ needle: "const count = $state(0);" }],
      expectedReferenced: ["count"],
    },
  ];

  for (const c of cases) {
    test(c.name, () => {
      const res = extractSvelteTypeScriptForLint(c.source);
      expect(res.scriptCount).toBe(c.expectedScriptCount);
      expect(res.code).not.toBeNull();
      const extracted = res.code ?? "";

      for (const check of c.expectedLineChecks) {
        expect(findLineNumber(extracted, check.needle)).toBe(
          findLineNumber(c.source, check.needle),
        );
      }
      expect(res.referencedTemplateIdentifiers).toEqual([
        ...c.expectedReferenced,
      ]);
    });
  }

  test("<script> を持たない純テンプレート .svelte は code: null を返す", () => {
    const res = extractSvelteTypeScriptForLint("<div>Static Only</div>\n");
    expect(res.code).toBeNull();
    expect(res.scriptCount).toBe(0);
  });
});

describe("svelteLint: 実 bun lint による Type-Aware 検査とパス・行番号逆変換", () => {
  const BASE_TSCONFIG = JSON.stringify(
    {
      compilerOptions: {
        strict: true,
        target: "ESNext",
        module: "ESNext",
        moduleResolution: "bundler",
        allowImportingTsExtensions: true,
        noEmit: true,
        verbatimModuleSyntax: true,
      },
      include: ["src/**/*.ts"],
    },
    null,
    2,
  );

  test("テンプレート参照のみの import / Runes 変数を含む健全な .svelte は .gitignore に .svelte-check/ があっても誤検知ゼロで合格する", async () => {
    await withTempDir("ank-svelte-lint-ok-", (dir) => {
      mkdirSync(path.join(dir, ".git"), { recursive: true });
      mkdirSync(path.join(dir, "src", "core"), { recursive: true });
      mkdirSync(path.join(dir, "src", "components"), { recursive: true });
      writeFileSync(
        path.join(dir, ".gitignore"),
        "node_modules/\n.svelte-check/\n.svelte-check\ndist/\n",
        "utf8",
      );
      writeFileSync(path.join(dir, "tsconfig.json"), BASE_TSCONFIG, "utf8");
      writeFileSync(
        path.join(dir, "src", "core", "status.ts"),
        [
          "/** 状態種別 */",
          'export type StatusKind = "idle" | "busy";',
          "/** ラベル変換 */",
          "export function describeStatus(kind: StatusKind): string {",
          '  return kind === "idle" ? "待機中" : "実行中";',
          "}",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src", "components", "ChildIcon.svelte"),
        "<span>*</span>\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, "src", "components", "StatusPanel.svelte"),
        [
          '<script lang="ts">',
          '  import type { StatusKind } from "../core/status.ts";',
          '  import { describeStatus } from "../core/status.ts";',
          '  import ChildIcon from "./ChildIcon.svelte";',
          "",
          "  interface Props {",
          "    readonly status: StatusKind;",
          "    value?: string;",
          "  }",
          "",
          '  let { status, value = $bindable("") }: Props = $props();',
          "  let clicks = $state(0);",
          "  const label = $derived(describeStatus(status));",
          "",
          "  function increment(): void {",
          "    clicks += 1;",
          "  }",
          "</script>",
          "",
          "<section>",
          "  <ChildIcon />",
          "  <p>{label} ({value})</p>",
          '  <button type="button" onclick={increment}>{clicks}</button>',
          "</section>",
          "",
        ].join("\n"),
        "utf8",
      );

      expect(
        runSvelteExtractedTypeAwareLint({
          runner: defaultRunCommand,
          rootDir: dir,
          lintCfg: undefined,
          publicEntryFiles: [],
        }),
      ).toBe(true);

      expect(
        runSvelteTemplateAstLint({
          runner: defaultRunCommand,
          rootDir: dir,
          lintCfg: undefined,
        }),
      ).toBe(true);
    });
  }, 30_000);

  interface ViolationCase {
    readonly name: string;
    readonly svelteLines: readonly string[];
    readonly targetLineMarker: string;
    readonly expectedRuleToken: string;
    readonly mode: "script" | "template";
  }

  const violationCases: readonly ViolationCase[] = [
    {
      name: "<script lang='ts'> 内のネスト三項演算子 (no-nested-ternary) を元の .svelte パスと正確な行番号で報告する",
      mode: "script",
      svelteLines: [
        "<!-- Header comment -->",
        '<script lang="ts">',
        "  const { score }: { score: number } = $props();",
        '  const rank = score > 80 ? "A" : score > 50 ? "B" : "C";',
        "</script>",
        "<p>{rank}</p>",
      ],
      targetLineMarker: "score > 80 ?",
      expectedRuleToken: "no-nested-ternary",
    },
    {
      name: "<script lang='ts'> 内の Type-Aware switch 網羅漏れ (switch-exhaustiveness-check) を元の .svelte パスと行番号で報告する",
      mode: "script",
      svelteLines: [
        '<script lang="ts">',
        '  type Mode = "alpha" | "beta" | "gamma";',
        "  const { mode }: { mode: Mode } = $props();",
        "  function toCode(m: Mode): number {",
        "    switch (m) {",
        '      case "alpha":',
        "        return 1;",
        '      case "beta":',
        "        return 2;",
        "    }",
        "    return 0;",
        "  }",
        "  const code = $derived(toCode(mode));",
        "</script>",
        "<span>{code}</span>",
      ],
      targetLineMarker: "switch (m)",
      expectedRuleToken: "switch-exhaustiveness-check",
    },
    {
      name: "テンプレート内の type 未指定 <button> (svelte/button-has-type) を検出する",
      mode: "template",
      svelteLines: [
        '<script lang="ts">',
        '  const text = "送信";',
        "</script>",
        "<button>{text}</button>",
      ],
      targetLineMarker: "<button>",
      expectedRuleToken: "button-has-type",
    },
  ];

  for (const c of violationCases) {
    test(
      c.name,
      async () => {
        await withTempDir("ank-svelte-lint-ng-", (dir) => {
          mkdirSync(path.join(dir, "src", "components"), { recursive: true });
          writeFileSync(path.join(dir, "tsconfig.json"), BASE_TSCONFIG, "utf8");
          const svelteContent = `${c.svelteLines.join("\n")}\n`;
          const relSvelte = "src/components/BrokenView.svelte";
          writeFileSync(path.join(dir, relSvelte), svelteContent, "utf8");
          const expectedLine = findLineNumber(
            svelteContent,
            c.targetLineMarker,
          );

          let caughtMessage = "";
          try {
            if (c.mode === "script") {
              runSvelteExtractedTypeAwareLint({
                runner: defaultRunCommand,
                rootDir: dir,
                lintCfg: undefined,
                publicEntryFiles: [],
              });
            } else {
              runSvelteTemplateAstLint({
                runner: defaultRunCommand,
                rootDir: dir,
                lintCfg: undefined,
              });
            }
          } catch (err) {
            caughtMessage = err instanceof Error ? err.message : String(err);
          }

          expect(caughtMessage).not.toBe("");
          expect(caughtMessage).toContain(relSvelte);
          expect(
            caughtMessage.includes(`:${expectedLine}:`) ||
              caughtMessage.includes(`line="${expectedLine}"`),
          ).toBe(true);
          expect(caughtMessage).toContain(c.expectedRuleToken);
          expect(caughtMessage).not.toContain("ank-svelte-lint-");
        });
      },
      30_000,
    );
  }
});
