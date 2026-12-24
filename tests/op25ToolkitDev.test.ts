import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  collectGitChangelog,
  generateChangelogFile,
} from "../src/changelog.ts";
import { renderSafeReadmeMarkdown } from "../src/readme.ts";
import { createAppDefines, readmeAssetsPlugin } from "../src/vite.ts";

function runGit(cwd: string, args: string[]): void {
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
}

describe("toolkit-dev 第 25 次改修検証", () => {
  test("350 件超の Dev コミットがあっても最古タグのユーザー向け履歴を保持し、limit は分類後件数へ適用する", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-cl-full-"));
    try {
      runGit(dir, ["init", "-b", "main"]);
      runGit(dir, ["config", "user.name", "Test"]);
      runGit(dir, ["config", "user.email", "test@example.com"]);

      writeFileSync(path.join(dir, "README.md"), "init\n", "utf8");
      runGit(dir, ["add", "README.md"]);
      runGit(dir, ["commit", "-m", "Add: 最古タグの機能"]);
      runGit(dir, ["tag", "v1.0.0"]);

      // fast-import で 360 件の Dev: コミットを高速投入する
      const lines: string[] = [];
      let mark = 1;
      for (let i = 0; i < 360; i += 1) {
        const msg = `Dev: 内部作業 ${i}`;
        const content = `step ${i}\n`;
        const contentBytes = Buffer.byteLength(content, "utf8");
        const msgBytes = Buffer.byteLength(msg, "utf8");
        lines.push(`commit refs/heads/main`);
        lines.push(`mark :${mark}`);
        lines.push(`committer Test <test@example.com> ${1700000000 + i} +0000`);
        lines.push(`data ${msgBytes}`);
        lines.push(msg);
        if (i === 0) {
          lines.push(`from refs/heads/main^0`);
        }
        lines.push(`M 100644 inline dev.txt`);
        lines.push(`data ${contentBytes}`);
        lines.push(content);
        mark += 1;
      }
      const importProc = Bun.spawnSync(["git", "fast-import", "--quiet"], {
        cwd: dir,
        stdin: Buffer.from(`${lines.join("\n")}\n`, "utf8"),
        stdout: "pipe",
        stderr: "pipe",
      });
      if (importProc.exitCode !== 0) {
        throw new Error(new TextDecoder().decode(importProc.stderr));
      }
      runGit(dir, ["reset", "--hard", "HEAD"]);

      // 既定（limit: 0）で最古タグ v1.0.0 が欠落しないこと
      const res = generateChangelogFile({
        cwd: dir,
        outputFile: "README/CHANGELOG.md",
      });
      const md = readFileSync(res.outputPath, "utf8");
      expect(md).toContain("## [1.0.0]");
      expect(md).toContain("最古タグの機能");

      // 分類後 limit: 1 でも 360 件の Dev: に押し出されず最古タグ 1 件を返すこと
      const filtered = collectGitChangelog({ cwd: dir, limit: 1 });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]?.version).toBe("v1.0.0");
      expect(filtered[0]?.commits[0]?.summary).toBe("最古タグの機能");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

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
      const html = JSON.parse(defines.__APP_README_HTML__ ?? '""') as string;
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

      // 不正なパーセントエンコードでも例外を出さず next() する
      let nextCalled = false;
      middleware?.(
        { url: "/README/img/%E0%A4%A" },
        { statusCode: 0, setHeader() {}, end() {} },
        () => {
          nextCalled = true;
        },
      );
      expect(nextCalled).toBe(true);

      // ../secret.txt は拒否して next() する
      nextCalled = false;
      middleware?.(
        { url: "/README/img/..%2F..%2Fsecret.txt" },
        { statusCode: 0, setHeader() {}, end() {} },
        () => {
          nextCalled = true;
        },
      );
      expect(nextCalled).toBe(true);

      // 正規ファイルは 200 image/svg+xml で配信する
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

      // generateBundle で README/img/sample.svg が emit される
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
