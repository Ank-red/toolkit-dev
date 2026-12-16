import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertStableVersion,
  type CommandRunner,
  isCratesVersionPublished,
  isNpmVersionPublished,
  type RegistryFetcher,
  runAssertStableCli,
  runCiRelease,
} from "../src/ciRelease.ts";

const tempDirs: string[] = [];

function createTempProject(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ank-ci-release-test-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    writeFileSync(path.join(dir, rel), content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("assertStableVersion / assert-stable", () => {
  test("安定版 SemVer（v あり/なし）を受け入れ、プレリリースや不正形式を拒否する", () => {
    expect(assertStableVersion("1.0.0")).toBe("1.0.0");
    expect(assertStableVersion("v2.3.4")).toBe("2.3.4");
    expect(() => assertStableVersion("1.0.0-pre.1")).toThrow(
      /プレリリース版.*公開できません/,
    );
    expect(() => assertStableVersion("v1.0.0-rc.2")).toThrow(
      /プレリリース版.*公開できません/,
    );
    expect(() => assertStableVersion("not-a-semver")).toThrow();
  });

  test("runAssertStableCli は package.json の現在バージョンを検証できる", () => {
    const stableDir = createTempProject({
      "package.json": JSON.stringify({
        name: "@ankred/demo",
        version: "1.2.3",
      }),
    });
    expect(() => runAssertStableCli(["--cwd", stableDir])).not.toThrow();

    const preDir = createTempProject({
      "package.json": JSON.stringify({
        name: "@ankred/demo",
        version: "1.2.3-pre.1",
      }),
    });
    expect(() => runAssertStableCli(["--cwd", preDir])).toThrow(
      /プレリリース版/,
    );
  });
});

describe("外部レジストリ公開済み判定", () => {
  test("npm レジストリの 404・未公開・公開済みを判定する", async () => {
    let requestedUrl = "";
    const fetcher: RegistryFetcher = async (url) => {
      requestedUrl = url;
      return {
        status: 200,
        json: async () => ({ versions: { "1.0.0": {} } }),
      };
    };

    expect(
      await isNpmVersionPublished("@ankred/toolkit-dev", "1.0.0", fetcher),
    ).toBe(true);
    expect(requestedUrl).toBe(
      "https://registry.npmjs.org/@ankred%2Ftoolkit-dev",
    );
    expect(
      await isNpmVersionPublished("@ankred/toolkit-dev", "1.0.1", fetcher),
    ).toBe(false);

    const notFound: RegistryFetcher = async () => ({
      status: 404,
      json: async () => ({}),
    });
    expect(
      await isNpmVersionPublished("@ankred/new-pkg", "1.0.0", notFound),
    ).toBe(false);
  });

  test("crates.io レジストリの 404・未公開・公開済みを判定する", async () => {
    let capturedUa = "";
    const fetcher: RegistryFetcher = async (_url, init) => {
      capturedUa = init?.headers?.["User-Agent"] ?? "";
      return {
        status: 200,
        json: async () => ({ versions: [{ num: "1.0.0" }] }),
      };
    };

    expect(await isCratesVersionPublished("toolkit-vr", "1.0.0", fetcher)).toBe(
      true,
    );
    expect(capturedUa).toContain("ankred-toolkit-dev-ci-release");
    expect(await isCratesVersionPublished("toolkit-vr", "1.0.1", fetcher)).toBe(
      false,
    );

    const notFound: RegistryFetcher = async () => ({
      status: 404,
      json: async () => ({}),
    });
    expect(
      await isCratesVersionPublished("toolkit-vr", "1.0.0", notFound),
    ).toBe(false);
  });
});

describe("runCiRelease — プレリリース隔離・冪等性・公開フロー", () => {
  test("prime push 時に過去コミットの既存タグがある場合はタグ作成・Release・公開を全てスキップする", async () => {
    const dir = createTempProject({
      "package.json": JSON.stringify({
        name: "@ankred/toolkit-ui",
        version: "1.0.0",
        private: false,
      }),
    });
    const outputFile = path.join(dir, "github-output.txt");
    const calls: string[][] = [];
    const runner: CommandRunner = (cmd) => {
      calls.push(cmd);
      if (cmd[0] === "git" && cmd[1] === "rev-parse") {
        const rev = cmd[cmd.length - 1];
        if (rev === "HEAD") {
          return { exitCode: 0, stdout: "new-merge-sha\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "old-tag-sha\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const result = await runCiRelease({
      cwd: dir,
      npm: true,
      outputPath: outputFile,
      env: { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/prime" },
      runCommand: runner,
      generateNotes: () => "## 変更\n- テスト",
    });

    expect(result.skipped).toBe(true);
    expect(result.tagCreated).toBe(false);
    expect(result.npmPublished).toBe(false);
    expect(calls.some((c) => c[0] === "gh" || c[0] === "npm")).toBe(false);
    expect(readFileSync(outputFile, "utf8")).toContain("skipped=true");
  });

  test("prime push の再実行時（既存タグが現在の HEAD を指す場合）はタグ作成のみスキップし、未完了の Release・npm 公開を続行する", async () => {
    const dir = createTempProject({
      "package.json": JSON.stringify({
        name: "@ankred/toolkit-dev",
        version: "1.0.1",
        private: false,
      }),
    });
    const calls: string[][] = [];
    const runner: CommandRunner = (cmd) => {
      calls.push(cmd);
      if (cmd[0] === "git" && cmd[1] === "rev-parse") {
        return { exitCode: 0, stdout: "same-head-sha\n", stderr: "" };
      }
      if (cmd[0] === "gh" && cmd[1] === "release" && cmd[2] === "view") {
        return { exitCode: 0, stdout: "v1.0.1\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const fetcher: RegistryFetcher = async () => ({
      status: 200,
      json: async () => ({ versions: { "1.0.0": {} } }),
    });

    const result = await runCiRelease({
      cwd: dir,
      npm: true,
      env: { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/prime" },
      runCommand: runner,
      fetchRegistry: fetcher,
      generateNotes: () => "### 修正\n- 再実行対応",
    });

    expect(result.skipped).toBe(false);
    expect(result.tagCreated).toBe(false);
    expect(result.releaseUpdated).toBe(true);
    expect(result.npmPublished).toBe(true);
    expect(calls.some((c) => c[0] === "git" && c.includes("tag"))).toBe(false);
    expect(calls).toContainEqual(["npm", "publish", "--access", "public"]);
  });

  test("プレリリース版は --prerelease=false や --npm / --crates が指定されても強制的にプレリリース扱いとし、レジストリ公開を完全に遮断する", async () => {
    const dir = createTempProject({
      "package.json": JSON.stringify({
        name: "@ankred/we-blog",
        version: "1.0.0-pre.6",
        private: false,
      }),
    });
    const outputFile = path.join(dir, "github-output.txt");
    const calls: string[][] = [];
    const runner: CommandRunner = (cmd) => {
      calls.push(cmd);
      if (cmd[0] === "git" && cmd[1] === "rev-parse") {
        return { exitCode: 1, stdout: "", stderr: "" };
      }
      if (cmd[0] === "gh" && cmd[1] === "release" && cmd[2] === "view") {
        return { exitCode: 1, stdout: "", stderr: "not found" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    let fetchCalled = false;
    const fetcher: RegistryFetcher = async () => {
      fetchCalled = true;
      return { status: 404, json: async () => ({}) };
    };

    const result = await runCiRelease({
      cwd: dir,
      npm: true,
      crates: true,
      prerelease: "false",
      outputPath: outputFile,
      env: { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/prime" },
      runCommand: runner,
      fetchRegistry: fetcher,
      generateNotes: () => "### 追加\n- テスト機能 (`abc1234`)",
    });

    expect(result.skipped).toBe(false);
    expect(result.tagName).toBe("v1.0.0-pre.6");
    expect(result.isPrerelease).toBe(true);
    expect(result.tagCreated).toBe(true);
    expect(result.releaseUpdated).toBe(true);
    expect(result.npmPublished).toBe(false);
    expect(result.cratesPublished).toBe(false);
    expect(result.shouldPublishCrates).toBe(false);
    expect(fetchCalled).toBe(false);

    const createCall = calls.find(
      (c) => c[0] === "gh" && c[1] === "release" && c[2] === "create",
    );
    expect(createCall).toBeDefined();
    expect(createCall).toContain("--prerelease");
    expect(calls.some((c) => c[0] === "npm")).toBe(false);
    expect(calls.some((c) => c[0] === "cargo")).toBe(false);

    const out = readFileSync(outputFile, "utf8");
    expect(out).toContain("is_prerelease=true");
    expect(out).toContain("should_publish_crates=false");
  });

  test("未タグの安定版 prime push でタグ作成・正式 GitHub Release・npm 公開を一気通貫で実行する", async () => {
    const dir = createTempProject({
      "package.json": JSON.stringify({
        name: "@ankred/toolkit-dev",
        version: "1.0.1",
        private: false,
      }),
    });
    const calls: string[][] = [];
    const runner: CommandRunner = (cmd) => {
      calls.push(cmd);
      if (cmd[0] === "git" && cmd[1] === "rev-parse") {
        return { exitCode: 1, stdout: "", stderr: "" };
      }
      if (cmd[0] === "gh" && cmd[1] === "release" && cmd[2] === "view") {
        return { exitCode: 1, stdout: "", stderr: "not found" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const fetcher: RegistryFetcher = async () => ({
      status: 200,
      json: async () => ({ versions: { "1.0.0": {} } }),
    });

    const result = await runCiRelease({
      cwd: dir,
      npm: true,
      env: { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/prime" },
      runCommand: runner,
      fetchRegistry: fetcher,
      generateNotes: () => "### 追加\n- 統合リリース機能 (`1234567`)",
    });

    expect(result.skipped).toBe(false);
    expect(result.tagName).toBe("v1.0.1");
    expect(result.isPrerelease).toBe(false);
    expect(result.tagCreated).toBe(true);
    expect(result.releaseUpdated).toBe(true);
    expect(result.npmPublished).toBe(true);

    const createCall = calls.find(
      (c) => c[0] === "gh" && c[1] === "release" && c[2] === "create",
    );
    expect(createCall).toBeDefined();
    expect(createCall).not.toContain("--prerelease");
    expect(calls).toContainEqual(["npm", "publish", "--access", "public"]);
  });

  test("package.json が private: true の場合は安定版でも npm publish をスキップする", async () => {
    const dir = createTempProject({
      "package.json": JSON.stringify({
        name: "@ankred/we-blog",
        version: "1.0.0",
        private: true,
      }),
    });
    const calls: string[][] = [];
    const runner: CommandRunner = (cmd) => {
      calls.push(cmd);
      if (cmd[0] === "gh" && cmd[1] === "release" && cmd[2] === "view") {
        return { exitCode: 0, stdout: "ok", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const result = await runCiRelease({
      cwd: dir,
      npm: true,
      env: {
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/tags/v1.0.0",
        GITHUB_REF_NAME: "v1.0.0",
      },
      runCommand: runner,
      generateNotes: () => "Release v1.0.0",
    });

    expect(result.npmPublished).toBe(false);
    expect(calls.some((c) => c[0] === "npm")).toBe(false);
  });

  test("npm に公開済みバージョンの再実行は冪等にスキップする", async () => {
    const dir = createTempProject({
      "package.json": JSON.stringify({
        name: "@ankred/toolkit-dev",
        version: "1.0.0",
        private: false,
      }),
    });
    const calls: string[][] = [];
    const runner: CommandRunner = (cmd) => {
      calls.push(cmd);
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const fetcher: RegistryFetcher = async () => ({
      status: 200,
      json: async () => ({ versions: { "1.0.0": {} } }),
    });

    const result = await runCiRelease({
      cwd: dir,
      npm: true,
      env: {
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/tags/v1.0.0",
        GITHUB_REF_NAME: "v1.0.0",
      },
      runCommand: runner,
      fetchRegistry: fetcher,
      generateNotes: () => "Release v1.0.0",
    });

    expect(result.npmPublished).toBe(false);
    expect(calls.some((c) => c[0] === "npm")).toBe(false);
  });

  test("Pure Rust クレートの --crates で未公開安定版なら should_publish_crates=true を出力し、--publish-crates-only で公開できる", async () => {
    const dir = createTempProject({
      "Cargo.toml": [
        "[package]",
        'name = "toolkit-vr"',
        'version = "1.0.1"',
      ].join("\n"),
    });
    const outputFile = path.join(dir, "github-output.txt");
    const calls: string[][] = [];
    const runner: CommandRunner = (cmd) => {
      calls.push(cmd);
      if (cmd[0] === "git" && cmd[1] === "rev-parse") {
        return { exitCode: 1, stdout: "", stderr: "" };
      }
      if (cmd[0] === "gh" && cmd[1] === "release" && cmd[2] === "view") {
        return { exitCode: 1, stdout: "", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const fetcher: RegistryFetcher = async () => ({
      status: 200,
      json: async () => ({ versions: [{ num: "1.0.0" }] }),
    });

    const step1 = await runCiRelease({
      cwd: dir,
      crates: true,
      outputPath: outputFile,
      env: { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/prime" },
      runCommand: runner,
      fetchRegistry: fetcher,
      generateNotes: () => "### 追加\n- 新規機能",
    });

    expect(step1.shouldPublishCrates).toBe(true);
    expect(step1.cratesPublished).toBe(false);
    expect(readFileSync(outputFile, "utf8")).toContain(
      "should_publish_crates=true",
    );

    const step2 = await runCiRelease({
      cwd: dir,
      publishCratesOnly: true,
      env: { CARGO_REGISTRY_TOKEN: "oidc-temp-token" },
      runCommand: runner,
      fetchRegistry: fetcher,
    });

    expect(step2.cratesPublished).toBe(true);
    expect(calls).toContainEqual(["cargo", "publish"]);
  });

  test("--publish-crates-only はプレリリース版に対して即座に例外を投げる", async () => {
    const dir = createTempProject({
      "Cargo.toml": [
        "[package]",
        'name = "toolkit-vr"',
        'version = "1.0.1-pre.1"',
      ].join("\n"),
    });

    await expect(
      runCiRelease({
        cwd: dir,
        publishCratesOnly: true,
        env: { CARGO_REGISTRY_TOKEN: "oidc-temp-token" },
      }),
    ).rejects.toThrow(/プレリリース版.*公開できません/);
  });
});
