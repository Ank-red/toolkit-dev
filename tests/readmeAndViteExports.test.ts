import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildNodeCompatibleExports } from "../src/buildExports.ts";
import { verifyDistExportsSync } from "../src/packageVerify.ts";
import {
  loadAndRenderAppReadme,
  renderSafeReadmeMarkdown,
  sanitizeReadmeUrl,
} from "../src/readme.ts";
import {
  createAppDefines,
  extractAppMeta,
  readmeAssetsPlugin,
} from "../src/vite.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

function runGitIn(cwd: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${new TextDecoder().decode(proc.stderr)}`,
    );
  }
  return new TextDecoder().decode(proc.stdout).trim();
}

describe("readme: sanitizeReadmeUrl セキュリティ検証", () => {
  test("危険な URL スキーム・プロトコル相対・上位脱出・バックスラッシュを完全遮断する", () => {
    const blocked = [
      "",
      "   ",
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "java script:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "DATA:image/svg+xml,<svg onload=alert(1)>",
      "file:///etc/passwd",
      "blob:https://example.com/uuid",
      "//evil.example/payload.js",
      "  //evil.example/x",
      "&#106;avascript:alert(1)",
      "mailto:user@example.com",
      "../secret.png",
      "./a/../../secret.png",
      "images/%2e%2e/secret.png",
      "images\\overview.svg",
      "https://[invalid",
    ];

    for (const raw of blocked) {
      expect(sanitizeReadmeUrl(raw)).toBeNull();
    }
  });

  test("安全な外部 URL・フラグメント・相対パスおよび imageBaseUrl 結合を許可する", () => {
    expect(sanitizeReadmeUrl("https://github.com/Ank-red/toolkit-dev")).toBe(
      "https://github.com/Ank-red/toolkit-dev",
    );
    expect(sanitizeReadmeUrl("http://localhost:5173/docs")).toBe(
      "http://localhost:5173/docs",
    );
    expect(sanitizeReadmeUrl("#導入ガイド")).toBe("#導入ガイド");
    expect(sanitizeReadmeUrl("./README/img/overview.svg")).toBe(
      "./README/img/overview.svg",
    );
    expect(
      sanitizeReadmeUrl("./README/img/overview.svg", { allowRelative: false }),
    ).toBeNull();

    expect(
      sanitizeReadmeUrl("./README/img/overview.svg", {
        imageBaseUrl: "https://raw.githubusercontent.com/Ank-red/app/prime/",
      }),
    ).toBe(
      "https://raw.githubusercontent.com/Ank-red/app/prime/README/img/overview.svg",
    );
    expect(
      sanitizeReadmeUrl("README/img/overview.svg", {
        imageBaseUrl: "/docs-assets/",
      }),
    ).toBe("/docs-assets/README/img/overview.svg");

    // 不正な imageBaseUrl は Fail-Closed で遮断
    expect(
      sanitizeReadmeUrl("./README/img/overview.svg", {
        imageBaseUrl: "javascript:alert(1)",
      }),
    ).toBeNull();
    expect(
      sanitizeReadmeUrl("./README/img/overview.svg", {
        imageBaseUrl: "//evil.example/assets",
      }),
    ).toBeNull();
  });
});

describe("readme: renderSafeReadmeMarkdown 変換・XSS 防御検証", () => {
  test("生 HTML タグ・イベントハンドラ・危険リンク・危険画像・HTML コメントを無害化する", () => {
    const md = [
      "<!-- 内部メモ: 出力されない -->",
      "# サンプル",
      "",
      '<script>alert("xss")</script>',
      '<img src="x" onerror="alert(1)">',
      '<iframe src="https://evil.example"></iframe>',
      "",
      "[危険1](javascript:alert(1))",
      "[危険2](JaVaScRiPt:alert(2))",
      "[危険3](data:text/html,<script>alert(3)</script>)",
      "[危険4](//evil.example/phish)",
      "![危険画像](../secret.png)",
    ].join("\n");

    const rendered = renderSafeReadmeMarkdown(md);
    expect(rendered.html).not.toContain("内部メモ");
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).not.toContain("<iframe");
    expect(rendered.html).not.toContain("<img ");
    expect(rendered.html).not.toMatch(/<[a-z][^>]*\sonerror=/i);
    expect(rendered.html).not.toContain("javascript:");
    expect(rendered.html).toContain(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;",
    );
    expect(rendered.html).toContain(
      "&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;",
    );
    expect(rendered.html).toContain(
      '<span class="readme-blocked-link">危険1</span>',
    );
    expect(rendered.html).toContain(
      '<span class="readme-blocked-link">危険2</span>',
    );
    expect(rendered.html).toContain(
      '<span class="readme-blocked-link">危険3</span>',
    );
    expect(rendered.html).toContain(
      '<span class="readme-blocked-link">危険4</span>',
    );
    expect(rendered.html).toContain(
      '<span class="readme-blocked-image">危険画像</span>',
    );
  });

  test("見出し TOC 重複回避・可変長コードブロック・GFM テーブル・GitHub Alerts・リスト・画像ベース URL を正しく変換する", () => {
    const md = [
      "# ANKRED ガイド",
      "",
      "## 使い方",
      "",
      "### 使い方",
      "",
      "#### 詳細",
      "",
      "##### 目次外レベル5",
      "",
      "![概要図](./README/img/overview.svg)",
      "",
      "[外部](https://ank.red) と [アンカー](#使い方) と `**コード内は非変換**` と **太字** と *斜体* と ~~打消~~",
      "",
      "> [!NOTE]",
      "> 注意事項の **本文** です。",
      "",
      "> [!WARNING]",
      "> 警告メッセージです。",
      "",
      "> 通常引用です。",
      "",
      "| コマンド | 説明 |",
      "| :--- | ---: |",
      "| `ank-dev \\| pipe` | 説明セル |",
      "",
      "- [x] 完了タスク",
      "- [ ] 未完了タスク",
      "  - ネスト項目",
      "",
      "1. 手順1",
      "2. 手順2",
      "",
      "---",
      "",
      "````markdown",
      "```ts",
      "<!-- フェンス内コメントは保持 -->",
      "const x = '<script>';",
      "```",
      "````",
    ].join("\n");

    const rendered = renderSafeReadmeMarkdown(md, {
      imageBaseUrl: "https://raw.githubusercontent.com/Ank-red/demo/prime",
    });

    expect(rendered.title).toBe("ANKRED ガイド");
    expect(rendered.toc).toEqual([
      { level: 1, id: "ankred-ガイド", text: "ANKRED ガイド" },
      { level: 2, id: "使い方", text: "使い方" },
      { level: 3, id: "使い方-2", text: "使い方" },
      { level: 4, id: "詳細", text: "詳細" },
    ]);

    expect(rendered.html).toContain(
      '<img src="https://raw.githubusercontent.com/Ank-red/demo/prime/README/img/overview.svg" alt="概要図" loading="lazy" />',
    );
    expect(rendered.html).toContain(
      '<a href="https://ank.red" target="_blank" rel="noopener noreferrer">外部</a>',
    );
    expect(rendered.html).toContain('<a href="#使い方">アンカー</a>');
    expect(rendered.html).toContain("<code>**コード内は非変換**</code>");
    expect(rendered.html).toContain("<strong>太字</strong>");
    expect(rendered.html).toContain("<em>斜体</em>");
    expect(rendered.html).toContain("<del>打消</del>");
    expect(rendered.html).toContain("markdown-alert-note");
    expect(rendered.html).toContain("markdown-alert-warning");
    expect(rendered.html).toContain("<blockquote>");
    expect(rendered.html).toContain("<table>");
    expect(rendered.html).toContain('style="text-align:right"');
    expect(rendered.html).toContain("<code>ank-dev | pipe</code>");
    expect(rendered.html).toContain(
      '<input type="checkbox" disabled checked /> 完了タスク',
    );
    expect(rendered.html).toContain(
      '<input type="checkbox" disabled /> 未完了タスク',
    );
    expect(rendered.html).toContain("<ol>");
    expect(rendered.html).toContain("<hr />");
    expect(rendered.html).toContain('<code class="language-markdown">');
    expect(rendered.html).toContain("&lt;!-- フェンス内コメントは保持 --&gt;");
    expect(rendered.html).toContain("&lt;script&gt;");
  });
});

describe("readme: loadAndRenderAppReadme ファイル読込・境界検証", () => {
  test("README.md を安全に読み込み、不在時は空結果を返し、上位パス脱出を拒否する", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-readme-"));
    try {
      // 不在時は空結果
      expect(loadAndRenderAppReadme({ cwd: dir })).toEqual({
        title: "",
        html: "",
        toc: [],
      });

      writeFileSync(
        path.join(dir, "README.md"),
        "# アプリガイド\n\n![図](./README/img/a.svg)\n",
        "utf8",
      );
      const rendered = loadAndRenderAppReadme({
        cwd: dir,
        imageBaseUrl: "/static",
      });
      expect(rendered.title).toBe("アプリガイド");
      expect(rendered.toc).toHaveLength(1);
      expect(rendered.html).toContain('src="/static/README/img/a.svg"');

      // パストラバーサル・絶対パスは拒否
      expect(() =>
        loadAndRenderAppReadme({ cwd: dir, readmeFile: "../outside.md" }),
      ).toThrow(/上位ディレクトリ参照/);
      expect(() =>
        loadAndRenderAppReadme({
          cwd: dir,
          readmeFile: path.join(dir, "README.md"),
        }),
      ).toThrow(/絶対パス/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("vite: リポジトリ URL 正規化・includeReadme / includeChangelog 注入", () => {
  test("github: / git@github.com: / ssh:// / git+https:// を標準 HTTPS URL へ正規化する", () => {
    const cases: [string, string, string][] = [
      [
        "github:Ank-red/toolkit-dev#v1.0.0-pre.7",
        "https://github.com/Ank-red/toolkit-dev",
        "toolkit-dev",
      ],
      [
        "git@github.com:Ank-red/machirun-driver.git",
        "https://github.com/Ank-red/machirun-driver",
        "machirun-driver",
      ],
      [
        "ssh://git@github.com/Ank-red/poto.git",
        "https://github.com/Ank-red/poto",
        "poto",
      ],
      [
        "git+https://github.com/Ank-red/money-keeper.git/",
        "https://github.com/Ank-red/money-keeper",
        "money-keeper",
      ],
    ];

    for (const [raw, expectedUrl, expectedName] of cases) {
      const meta = extractAppMeta({ name: "fallback", repository: raw });
      expect(meta.APP_REPOSITORY_URL).toBe(expectedUrl);
      expect(meta.APP_REPOSITORY_NAME).toBe(expectedName);
    }
  });

  test("createAppDefines({ includeReadme: true, includeChangelog: true }) が安全に定義を注入し、異常パス時もフォールバックする", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-vite-readme-"));
    try {
      runGitIn(dir, ["init", "-b", "main"]);
      runGitIn(dir, ["config", "user.name", "Test User"]);
      runGitIn(dir, ["config", "user.email", "test@example.com"]);

      writeFileSync(
        path.join(dir, "README.md"),
        "# テストアプリ\n\n## はじめに\n\n[安全](https://ank.red)\n",
        "utf8",
      );
      runGitIn(dir, ["add", "README.md"]);
      runGitIn(dir, ["commit", "-m", "Add: 初期画面を追加"]);

      const defines = createAppDefines({
        packageJson: {
          name: "demo-app",
          version: "1.2.3",
          repository: "github:Ank-red/demo-app#v1.2.3",
        },
        cwd: dir,
        includeChangelog: true,
        includeReadme: true,
      });

      const html = JSON.parse(defines["__APP_README_HTML__"] ?? '""') as string;
      const toc = JSON.parse(defines["__APP_README_TOC__"] ?? "[]") as {
        id: string;
        text: string;
      }[];
      const changelog = JSON.parse(defines["__APP_CHANGELOG__"] ?? "[]") as {
        commits: { summary: string }[];
      }[];

      expect(html).toContain('<h1 id="テストアプリ">テストアプリ</h1>');
      expect(toc.map((t) => t.text)).toEqual(["テストアプリ", "はじめに"]);
      expect(changelog[0]?.commits[0]?.summary).toBe("初期画面を追加");

      // 不正な readmeFile 指定時もクラッシュせず空値へフォールバック
      const fallbackDefines = createAppDefines({
        packageJson: { name: "demo-app", version: "1.2.3" },
        cwd: dir,
        includeReadme: true,
        readmeFile: "../escape.md",
      });
      expect(fallbackDefines["__APP_README_HTML__"]).toBe('""');
      expect(fallbackDefines["__APP_README_TOC__"]).toBe("[]");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("renderSafeReadmeMarkdown と createAppDefines が相対リンクを GitHub 絶対 URL へ変換する", () => {
    const rendered = renderSafeReadmeMarkdown(
      "[開発ガイド](./README/DEVELOPMENT.md) / [目次](#intro) / [危険](javascript:alert(1))",
      {
        linkBaseUrl: "https://github.com/Ank-red/demo-app/blob/prime",
      },
    );
    expect(rendered.html).toContain(
      'href="https://github.com/Ank-red/demo-app/blob/prime/README/DEVELOPMENT.md" target="_blank" rel="noopener noreferrer"',
    );
    expect(rendered.html).toContain('href="#intro"');
    expect(rendered.html).not.toContain("javascript:");

    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-readme-link-"));
    try {
      writeFileSync(
        path.join(dir, "README.md"),
        "詳細は [ライセンス](./LICENSE) を参照してください。\n",
        "utf8",
      );
      const defines = createAppDefines({
        packageJson: {
          name: "demo-app",
          repository: "https://github.com/Ank-red/demo-app",
        },
        cwd: dir,
        includeReadme: true,
        rewriteReadmeRelativeLinks: true,
      });
      const html = JSON.parse(defines["__APP_README_HTML__"] ?? '""') as string;
      expect(html).toContain(
        'href="https://github.com/Ank-red/demo-app/blob/prime/LICENSE" target="_blank" rel="noopener noreferrer"',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("readmeAssetsPlugin が不正エンコード URL・ディレクトリトラバーサルを安全に流し正規画像のみ配信する", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-assets-"));
    try {
      const imgDir = path.join(dir, "README", "img");
      mkdirSync(imgDir, { recursive: true });
      writeFileSync(path.join(imgDir, "sample.svg"), "<svg/>", "utf8");
      writeFileSync(path.join(dir, "secret.txt"), "secret", "utf8");

      const plugin = readmeAssetsPlugin({ rootDir: dir });
      let middleware:
        | ((
            req: { url?: string },
            res: {
              statusCode: number;
              setHeader: (k: string, v: string) => void;
              end: (body: Uint8Array) => void;
            },
            next: () => void,
          ) => void)
        | undefined;
      plugin.configureServer?.({
        middlewares: {
          use(handler) {
            middleware = handler;
          },
        },
      });
      expect(middleware).toBeDefined();

      let nextCalled = false;
      middleware?.(
        { url: "/README/img/%E0%A4%A" },
        { statusCode: 0, setHeader() {}, end() {} },
        () => {
          nextCalled = true;
        },
      );
      expect(nextCalled).toBe(true);

      nextCalled = false;
      middleware?.(
        { url: "/README/img/..%2F..%2Fsecret.txt" },
        { statusCode: 0, setHeader() {}, end() {} },
        () => {
          nextCalled = true;
        },
      );
      expect(nextCalled).toBe(true);

      let status = 0;
      let contentType = "";
      let body = "";
      nextCalled = false;
      middleware?.(
        { url: "/README/img/sample.svg" },
        {
          statusCode: 0,
          setHeader(k, v) {
            if (k === "Content-Type") contentType = v;
          },
          end(buf) {
            status = this.statusCode;
            body = new TextDecoder().decode(buf);
          },
        },
        () => {
          nextCalled = true;
        },
      );
      expect(nextCalled).toBe(false);
      expect(status).toBe(200);
      expect(contentType).toContain("image/svg+xml");
      expect(body).toBe("<svg/>");

      const emitted: Array<{ fileName: string }> = [];
      plugin.generateBundle?.call({
        emitFile(file) {
          emitted.push({ fileName: file.fileName });
        },
      });
      expect(emitted).toEqual([{ fileName: "README/img/sample.svg" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("dist: Node/Bun 互換 ESM エクスポート同期・非 Bun 依存検証", () => {
  test("dist/vite.js・dist/readme.js・dist/env.d.ts 等が最新ソースビルドと完全一致し、Bun. 参照・.ts import を含まない", async () => {
    const built = await buildNodeCompatibleExports(REPO_ROOT, {
      write: false,
      format: true,
    });

    const verified = verifyDistExportsSync({
      rootDir: REPO_ROOT,
      expectedFiles: built,
      forbidBunGlobal: true,
    });
    expect(verified.files).toContain("env.d.ts");
    expect(verified.runtimeFiles).toEqual([
      "contract.js",
      "crypto.js",
      "markdown.js",
      "readme.js",
      "sanitizeCss.js",
      "schema.js",
      "security.js",
      "vite.js",
    ]);

    // 生成済み ESM モジュールがそのまま動的 import で動作することも確認
    const distMarkdown = (await import(
      path.resolve(REPO_ROOT, "dist", "markdown.js")
    )) as typeof import("../src/markdown.ts");
    const distReadme = (await import(
      path.resolve(REPO_ROOT, "dist", "readme.js")
    )) as typeof import("../src/readme.ts");
    const distVite = (await import(
      path.resolve(REPO_ROOT, "dist", "vite.js")
    )) as typeof import("../src/vite.ts");

    const shifted = distMarkdown.renderSafeReadmeMarkdown(
      "# 記事見出し\n\n## 小見出し",
      { minHeadingLevel: 2 },
    );
    expect(shifted.title).toBe("記事見出し");
    expect(shifted.html).toContain('<h2 id="記事見出し">記事見出し</h2>');
    expect(shifted.html).toContain('<h3 id="小見出し">小見出し</h3>');
    expect(shifted.toc.map((t) => t.level)).toEqual([2, 3]);

    expect(distReadme.renderSafeReadmeMarkdown("# Hello").html).toContain(
      '<h1 id="hello">Hello</h1>',
    );
    expect(
      distVite.extractAppMeta({
        name: "app",
        repository: "git@github.com:Ank-red/app.git",
      }).APP_REPOSITORY_URL,
    ).toBe("https://github.com/Ank-red/app");
  });
});
