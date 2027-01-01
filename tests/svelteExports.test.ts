import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as svelteCompiler from "svelte/compiler";
import {
  buildSvelteLibraryExports,
  stripTsFromSvelteSnippets,
  verifySvelteComponentProps,
} from "../src/svelteExports.ts";
import { withTempDir } from "../src/testing.ts";

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(rootDir, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
}

describe("svelteExports: stripTsFromSvelteSnippets ({#snippet} の TS 型剥離)", () => {
  interface SnippetStripCase {
    readonly name: string;
    readonly input: string;
    readonly expected: string;
  }

  const cases: readonly SnippetStripCase[] = [
    {
      name: "基本の型注釈とオプショナル ? を除去する",
      input:
        "{#snippet itemRow(item: ItemType, active?: boolean)}<span>{item.id}:{active}</span>{/snippet}",
      expected:
        "{#snippet itemRow(item, active)}<span>{item.id}:{active}</span>{/snippet}",
    },
    {
      name: "コロンや括弧や ? を含む文字列デフォルト値・オブジェクトデフォルト値を壊さず型のみ除去する",
      input:
        '{#snippet badge(label: string = "a:b)?", cfg: { a: number; b?: string } = { a: 1, b: "x:y" })}<b>{label}{cfg.a}</b>{/snippet}',
      expected:
        '{#snippet badge(label = "a:b)?", cfg = { a: 1, b: "x:y" })}<b>{label}{cfg.a}</b>{/snippet}',
    },
    {
      name: "関数型パラメータ・分割代入パラメータ・ジェネリクス <T extends ...> を安全に剥離する",
      input:
        "{#snippet renderCell<T extends { id: string }>(row: T, fmt: (v: T) => string, { compact = false }: { compact?: boolean })}<td>{fmt(row)}{compact}</td>{/snippet}",
      expected:
        "{#snippet renderCell(row, fmt, { compact = false })}<td>{fmt(row)}{compact}</td>{/snippet}",
    },
    {
      name: "引数なし {#snippet empty()} や括弧なし {#snippet header} はそのまま維持する",
      input:
        "{#snippet empty()}<p>none</p>{/snippet}{#snippet header}<h1>H</h1>{/snippet}",
      expected:
        "{#snippet empty()}<p>none</p>{/snippet}{#snippet header}<h1>H</h1>{/snippet}",
    },
    {
      name: "<script> 内の文字列や HTML コメント内の擬似 {#snippet ...} は一切書き換えない",
      input: [
        '<script lang="ts">',
        '  const doc = "{#snippet fake(a: number)}";',
        "</script>",
        "<!-- {#snippet commented(x: string)} -->",
        "{#snippet real(x: number)}<i>{x}{doc}</i>{/snippet}",
      ].join("\n"),
      expected: [
        '<script lang="ts">',
        '  const doc = "{#snippet fake(a: number)}";',
        "</script>",
        "<!-- {#snippet commented(x: string)} -->",
        "{#snippet real(x)}<i>{x}{doc}</i>{/snippet}",
      ].join("\n"),
    },
  ];

  for (const c of cases) {
    test(c.name, () => {
      expect(stripTsFromSvelteSnippets(c.input)).toBe(c.expected);
    });
  }
});

describe("svelteExports: verifySvelteComponentProps (公開 Props 1:1 整合・camelCase 強制)", () => {
  const BASE_TYPES_TS = [
    "/** 共通基底 Props */",
    "export interface BaseControlProps {",
    "  readonly id?: string;",
    "  readonly disabled?: boolean;",
    "}",
  ].join("\n");

  interface PropsGuardCase {
    readonly name: string;
    readonly propsTs: string;
    readonly svelteCode: string;
    readonly allowedLowercaseOnProps?: readonly string[];
    readonly expectedErrorPattern: RegExp | null;
  }

  const cases: readonly PropsGuardCase[] = [
    {
      name: "別ファイル extends 継承メンバー・リネーム分割代入を含め 1:1 一致かつ camelCase イベント名なら合格する",
      propsTs: [
        'import type { BaseControlProps } from "./types.ts";',
        "export interface ActionBtnProps extends BaseControlProps {",
        "  readonly label: string;",
        "  readonly onClick?: () => void;",
        "}",
      ].join("\n"),
      svelteCode: [
        '<script lang="ts">',
        '  import type { ActionBtnProps } from "../core/svelteComponentProps.ts";',
        "  const { id, disabled = false, label: text, onClick }: ActionBtnProps = $props();",
        "</script>",
        '<button {id} {disabled} type="button" onclick={onClick}>{text}</button>',
      ].join("\n"),
      expectedErrorPattern: null,
    },
    {
      name: "...rest パターン使用時は基底 Props の個別列挙を強制せず合格する",
      propsTs: [
        'import type { BaseControlProps } from "./types.ts";',
        "export interface ActionBtnProps extends BaseControlProps {",
        "  readonly label: string;",
        "}",
      ].join("\n"),
      svelteCode: [
        '<script lang="ts">',
        '  import type { ActionBtnProps } from "../core/svelteComponentProps.ts";',
        "  const { label, ...rest }: ActionBtnProps = $props();",
        "</script>",
        '<button type="button" {...rest}>{label}</button>',
      ].join("\n"),
      expectedErrorPattern: null,
    },
    {
      name: "公開 Props インターフェースにあるが $props() で受け取っていない死蔵 Prop を検出する",
      propsTs: [
        "export interface ActionBtnProps {",
        "  readonly label: string;",
        "  readonly unusedBadge?: string;",
        "}",
      ].join("\n"),
      svelteCode: [
        '<script lang="ts">',
        "  const { label }: { label: string } = $props();",
        "</script>",
        "<span>{label}</span>",
      ].join("\n"),
      expectedErrorPattern: /unusedBadge.*死蔵 Prop/,
    },
    {
      name: "$props() で分割代入しているが公開 Props 型に存在しない型未定義 Prop を (...rest 併用時でも) 検出する",
      propsTs: [
        "export interface ActionBtnProps {",
        "  readonly label: string;",
        "}",
      ].join("\n"),
      svelteCode: [
        '<script lang="ts">',
        "  const { label, secretFlag, ...rest }: Record<string, unknown> = $props();",
        "</script>",
        "<span {...rest}>{label}{secretFlag}</span>",
      ].join("\n"),
      expectedErrorPattern: /secretFlag.*型未定義 Prop/,
    },
    {
      name: "小文字開始のイベントコールバック Prop (onclick / onchange 等) を拒否し camelCase を強制する",
      propsTs: [
        "export interface ActionBtnProps {",
        "  readonly label: string;",
        "  readonly onclick?: () => void;",
        "}",
      ].join("\n"),
      svelteCode: [
        '<script lang="ts">',
        "  const { label, onclick }: { label: string; onclick?: () => void } = $props();",
        "</script>",
        '<button type="button" {onclick}>{label}</button>',
      ].join("\n"),
      expectedErrorPattern: /onclick.*camelCase/,
    },
    {
      name: "allowedLowercaseOnProps に明示登録された非イベント語は例外として許容する",
      propsTs: [
        "export interface ActionBtnProps {",
        "  readonly online: boolean;",
        "}",
      ].join("\n"),
      svelteCode: [
        '<script lang="ts">',
        "  const { online }: { online: boolean } = $props();",
        "</script>",
        "<span>{online}</span>",
      ].join("\n"),
      allowedLowercaseOnProps: ["online"],
      expectedErrorPattern: null,
    },
  ];

  for (const c of cases) {
    test(c.name, async () => {
      await withTempDir("ank-props-guard-", (dir) => {
        writeFiles(dir, {
          "src/core/types.ts": BASE_TYPES_TS,
          "src/core/svelteComponentProps.ts": c.propsTs,
          "src/components/ActionBtn.svelte": c.svelteCode,
        });

        const run = () =>
          verifySvelteComponentProps({
            srcDir: path.join(dir, "src"),
            propsSourceModule: "core/svelteComponentProps",
            componentSpecs: [
              { name: "ActionBtn", propsName: "ActionBtnProps" },
            ],
            guardOptions: c.allowedLowercaseOnProps
              ? { allowedLowercaseOnProps: c.allowedLowercaseOnProps }
              : undefined,
          });

        if (c.expectedErrorPattern === null) {
          expect(run).not.toThrow();
        } else {
          expect(run).toThrow(c.expectedErrorPattern);
        }
      });
    });
  }
});

describe("svelteExports: buildSvelteLibraryExports エンドツーエンド生成検証", () => {
  test("型付き {#snippet} を含む Svelte 5 コンポーネントを純 JS .svelte と .d.ts へエラーなくビルドできる", async () => {
    await withTempDir("ank-svelte-build-e2e-", async (dir) => {
      writeFiles(dir, {
        "src/core/types.ts": [
          "/** リスト項目 */",
          "export interface ListEntry {",
          "  readonly id: string;",
          "  readonly title: string;",
          "}",
        ].join("\n"),
        "src/core/svelteComponentProps.ts": [
          'import type { ListEntry } from "./types.ts";',
          "/** リスト表示 Props */",
          "export interface EntryListProps {",
          "  readonly items: readonly ListEntry[];",
          "  readonly onSelect?: (id: string) => void;",
          "}",
        ].join("\n"),
        "src/index.ts": [
          'export type { ListEntry } from "./core/types.ts";',
          'export type { EntryListProps } from "./core/svelteComponentProps.ts";',
        ].join("\n"),
        "src/components/EntryList.svelte": [
          '<script lang="ts">',
          '  import type { ListEntry } from "../core/types.ts";',
          '  import type { EntryListProps } from "../core/svelteComponentProps.ts";',
          "",
          "  const { items, onSelect }: EntryListProps = $props();",
          "</script>",
          "",
          "{#snippet itemRow(entry: ListEntry, highlighted?: boolean)}",
          "  <li class:active={highlighted}>",
          '    <button type="button" onclick={() => onSelect?.(entry.id)}>{entry.title}</button>',
          "  </li>",
          "{/snippet}",
          "",
          "<ul>",
          "  {#each items as entry (entry.id)}",
          "    {@render itemRow(entry, false)}",
          "  {/each}",
          "</ul>",
          "",
        ].join("\n"),
      });

      const outputs = await buildSvelteLibraryExports(
        {
          rootDir: dir,
          packageLabel: "demo-svelte-lib",
          compiler: svelteCompiler,
          componentSpecs: [{ name: "EntryList", propsName: "EntryListProps" }],
        },
        { write: false, format: false },
      );

      const emittedSvelte = outputs["components/EntryList.svelte"] ?? "";
      expect(emittedSvelte).not.toContain('lang="ts"');
      expect(emittedSvelte).toContain("{#snippet itemRow(entry, highlighted)}");
      expect(emittedSvelte).not.toContain("entry: ListEntry");
      expect(outputs["svelte.d.ts"]).toContain("EntryListProps");
      expect(outputs["components/EntryList.svelte.d.ts"]).toContain(
        "Component<EntryListProps",
      );
    });
  });
});
