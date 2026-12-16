import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildMarkdownFence,
  DEFAULT_EXT_LANG_MAP,
  DEFAULT_EXTRA_IGNORE,
  filterTargetFiles,
  generateContextMarkdown,
  isForbiddenSecretPath,
} from "../src/context.ts";

describe("context: filterTargetFiles", () => {
  test("対象拡張子のみ抽出し、除外パターン・context*.md・ロックファイルをスキップする", () => {
    const files = [
      "src/index.ts",
      "src/App.svelte",
      "src-tauri/src/main.rs",
      "src-tauri/icons/icon.png",
      "src-tauri/binaries/ffmpeg.exe",
      "public/map/index.html",
      "work/shots_grid.json",
      "nested/shots_grid.json",
      "bun.lock",
      "Cargo.lock",
      "packages/web/package-lock.json",
      "packages/app/bun.lock",
      "src-tauri/Cargo.lock",
      "context_sample.md",
      ".env",
      ".env.local",
      "certs/private.key",
      "config/client_secret.json",
      "README.md",
    ];

    const filtered = filterTargetFiles(files, {
      extLangMap: DEFAULT_EXT_LANG_MAP,
      extraIgnore: [...DEFAULT_EXTRA_IGNORE, "public/map/", "work/"],
      ignoreBasenames: new Set(["shots_grid.json"]),
    });

    expect(filtered).toEqual([
      "README.md",
      "src-tauri/src/main.rs",
      "src/App.svelte",
      "src/index.ts",
    ]);
  });

  test("isForbiddenSecretPath は機密ディレクトリ・.dev.vars・*.env・秘密鍵拡張子を無条件除外し .example/.sample は許可する", () => {
    const forbidden = [
      ".dev.vars",
      ".dev.vars.local",
      ".envrc",
      ".npmrc",
      "production.env",
      "config/app.env.local",
      "keys/master.age",
      "vault/passwords.kdbx",
      "gpg/pub.asc",
      "gpg/secret.gpg",
      "secrets/api.json",
      "apps/web/private/config.ts",
      "credentials/service.json",
      ".worktrees/feat-a/src/index.ts",
      ".wrangler/state/v3/vars.json",
      ".git/config",
    ];
    for (const p of forbidden) {
      expect(isForbiddenSecretPath(p)).toBe(true);
    }

    const allowed = [
      ".env.example",
      ".env.sample",
      ".dev.vars.example",
      ".dev.vars.sample",
      "app.env.example",
      "src/env.ts",
      "src/privateHelper.ts",
    ];
    for (const p of allowed) {
      expect(isForbiddenSecretPath(p)).toBe(false);
    }
  });

  test("--ignore の Windows バックスラッシュ正規化とセグメント境界一致が正しく機能する", () => {
    const files = [
      "src/app/index.ts",
      "src/application.ts",
      "src/generated/types.ts",
      "src/generated-extra/types.ts",
      "dist/bundle.js",
      "distributed/worker.js",
    ];

    const filtered = filterTargetFiles(files, {
      extLangMap: DEFAULT_EXT_LANG_MAP,
      extraIgnore: [".\\src\\app", "src\\generated\\", "dist"],
      ignoreBasenames: new Set(),
    });

    expect(filtered).toEqual([
      "distributed/worker.js",
      "src/application.ts",
      "src/generated-extra/types.ts",
    ]);
  });
});

describe("context: buildMarkdownFence", () => {
  test("本文内の最長連続バッククォート数 + 1（最低 3）を返す", () => {
    expect(buildMarkdownFence("plain text")).toBe("```");
    expect(buildMarkdownFence("inline `code` and ``two``")).toBe("```");
    expect(buildMarkdownFence("```ts\nconst x = 1;\n```")).toBe("````");
    expect(buildMarkdownFence("````md\n```ts\n```\n````")).toBe("`````");
  });
});

describe("context: generateContextMarkdown", () => {
  test("先頭 ./ 付き outputFile を正規化して自己除外し、4連バッククォート含むファイルも破綻しない", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-context-"));
    try {
      const runGit = (args: string[]) => {
        const proc = Bun.spawnSync(["git", ...args], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
        });
        if (proc.exitCode !== 0) {
          throw new Error(new TextDecoder().decode(proc.stderr));
        }
      };
      runGit(["init", "-b", "main"]);
      writeFileSync(
        path.join(dir, "README.md"),
        "````md\n```ts\nconst a = 1;\n```\n````\n",
        "utf8",
      );
      writeFileSync(path.join(dir, "out.md"), "old output\n", "utf8");

      const res = await generateContextMarkdown({
        cwd: dir,
        outputFile: "./out.md",
      });
      expect(res.fileCount).toBe(1);
      const md = readFileSync(res.outputPath, "utf8");
      expect(md).toContain("`````markdown");
      expect(md).not.toContain("## out.md");
      expect(md.startsWith(`# ${path.basename(realpathSync(dir))}\n\n`)).toBe(
        true,
      );
      expect(md).not.toContain("以前のコード差分");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("機密パス・秘密鍵ヘッダ・Symlink 脱出を除外し、日本語ファイル名の列挙と総サイズ上限ガードが機能する", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-context-sec-"));
    const outsideDir = mkdtempSync(
      path.join(tmpdir(), "toolkit-dev-context-out-"),
    );
    try {
      const runGit = (args: string[]) => {
        const proc = Bun.spawnSync(["git", ...args], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
        });
        if (proc.exitCode !== 0) {
          throw new Error(new TextDecoder().decode(proc.stderr));
        }
      };
      runGit(["init", "-b", "main"]);

      // 通常の日本語ファイル名（core.quotePath=false 検証）
      mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFileSync(
        path.join(dir, "src", "日本語テスト.ts"),
        "export const greeting = 'こんにちは';\n",
        "utf8",
      );

      // 機密パス群（パス判定で除外されるべき）
      writeFileSync(path.join(dir, ".dev.vars"), "TOKEN=secret\n", "utf8");
      writeFileSync(path.join(dir, "backup.age"), "encrypted\n", "utf8");
      mkdirSync(path.join(dir, "secrets"), { recursive: true });
      writeFileSync(
        path.join(dir, "secrets", "config.json"),
        '{"apiKey":"x"}\n',
        "utf8",
      );
      mkdirSync(path.join(dir, ".worktrees", "branch-a"), { recursive: true });
      writeFileSync(
        path.join(dir, ".worktrees", "branch-a", "leak.ts"),
        "export const leaked = true;\n",
        "utf8",
      );

      // 拡張子は対象 (.ts) だが本文に秘密鍵ヘッダを含むファイル
      const pemHeader = `-----BEGIN ${"OPENSSH PRIVATE KEY"}-----`;
      writeFileSync(
        path.join(dir, "src", "embedded-pem.ts"),
        `const key = \`\n${pemHeader}\nbody\n\`;\n`,
        "utf8",
      );
      const ageSecret = `AGE-SECRET-KEY-1${"A".repeat(58)}`;
      writeFileSync(
        path.join(dir, "src", "embedded-age.ts"),
        `const age = "${ageSecret}";\n`,
        "utf8",
      );

      // 拡張子は対象 (.json) だが NUL バイトを含むバイナリファイル
      writeFileSync(
        path.join(dir, "src", "binary-corrupt.json"),
        Buffer.from([0x7b, 0x00, 0x7d]),
      );

      // リポジトリ外ディレクトリへのジャンクション / Symlink
      writeFileSync(
        path.join(outsideDir, "outside.ts"),
        "export const secretOutside = 1;\n",
        "utf8",
      );
      const linkedDir = path.join(dir, "linked-dir");
      symlinkSync(
        outsideDir,
        linkedDir,
        process.platform === "win32" ? "junction" : "dir",
      );

      // OS が許可する場合はファイル Symlink も追加検証
      let fileSymlinkCreated = false;
      try {
        symlinkSync(
          path.join(outsideDir, "outside.ts"),
          path.join(dir, "src", "linked-file.ts"),
          "file",
        );
        fileSymlinkCreated = true;
      } catch {
        // Windows 非開発者モードではファイル Symlink 作成権限がないためスキップ
      }

      const res = await generateContextMarkdown({
        cwd: dir,
        outputFile: "context_sec.md",
      });
      const md = readFileSync(res.outputPath, "utf8");

      expect(res.fileCount).toBe(1);
      expect(md).toContain("## src/日本語テスト.ts");
      expect(md).toContain("こんにちは");
      expect(md).not.toContain("TOKEN=secret");
      expect(md).not.toContain("apiKey");
      expect(md).not.toContain("leaked = true");
      expect(md).not.toContain(pemHeader);
      expect(md).not.toContain(ageSecret);
      expect(md).not.toContain("secretOutside");
      expect(res.skippedFiles).toContain("src/embedded-pem.ts");
      expect(res.skippedFiles).toContain("src/embedded-age.ts");
      expect(res.skippedFiles).toContain("src/binary-corrupt.json");
      if (fileSymlinkCreated) {
        expect(res.skippedFiles).toContain("src/linked-file.ts");
      }

      // 総出力サイズ上限ガード検証
      writeFileSync(
        path.join(dir, "src", "large.ts"),
        `export const payload = "${"x".repeat(2048)}";\n`,
        "utf8",
      );
      const capped = await generateContextMarkdown({
        cwd: dir,
        outputFile: "context_capped.md",
        maxTotalSizeKb: 1,
      });
      expect(capped.skippedFiles).toContain("src/large.ts");

      // 危険な outputFile 拒否
      await expect(
        generateContextMarkdown({ cwd: dir, outputFile: "../evil.md" }),
      ).rejects.toThrow();
      await expect(
        generateContextMarkdown({ cwd: dir, outputFile: ".git/config" }),
      ).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
