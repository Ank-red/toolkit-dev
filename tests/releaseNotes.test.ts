import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  formatReleaseNotes,
  generateReleaseNotesFromGit,
  isPrereleaseTag,
  parseCommitLines,
  resolvePreviousStableTag,
  runReleaseNotesCli,
} from "../src/releaseNotes.ts";

function runGitIn(cwd: string, args: string[]): void {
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

function createTempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "toolkit-dev-notes-"));
  runGitIn(dir, ["init", "-b", "main"]);
  runGitIn(dir, ["config", "user.name", "Test User"]);
  runGitIn(dir, ["config", "user.email", "test@example.com"]);
  return dir;
}

describe("releaseNotes: isPrereleaseTag", () => {
  test("parseSemver ベースで任意の SemVer プレリリース形式すべてを true と判定する", () => {
    expect(isPrereleaseTag("v1.0.0-pre.1")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-pre.6")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-preview.1")).toBe(true);
    expect(isPrereleaseTag("v2.0.0-alpha.1")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-alpha.1")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-beta.2")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-rc.1")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-canary.20261205")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-nightly.1")).toBe(true);
    expect(isPrereleaseTag("v1.0.0-exp.3")).toBe(true);
  });

  test("安定版や SemVer プレリリース以外のタグは false を返す", () => {
    expect(isPrereleaseTag("v1.0.0")).toBe(false);
    expect(isPrereleaseTag("v1.3.1")).toBe(false);
    expect(isPrereleaseTag("v1.3.1-hotfix")).toBe(false);
    expect(isPrereleaseTag("v1.3.1-machirun")).toBe(false);
  });
});

describe("releaseNotes: formatReleaseNotes", () => {
  test("プレフィックス分類・内部コミット除外・intro/footer 挿入が正しく機能する", () => {
    const raw = [
      "a1b2c3d|Add: 新しいマップモードを追加",
      "b2c3d4e|Change: 読み込み速度を改善",
      "c3d4e5f|Fix: 起動時のクラッシュを修正",
      "d4e5f6a|Dev: CI 設定を調整",
      "e5f6a7b|Chore: 依存関係を更新",
      "f6a7b8c|1.0.2",
      "1111111|temp",
      "2222222|Remove: 旧設定ファイルを削除",
      "3333333|Init",
      "4444444|Initial commit",
      "5555555|Init: リポジトリ初期化",
      "6666666|Init:",
      "7777777|Temp: 作業途中",
      "8888888|Initial commit.",
      "9999999|WIP",
    ].join("\n");

    const commits = parseCommitLines(raw);
    const md = formatReleaseNotes(commits, {
      intro: "アプリの最新リリースです。",
      footer: "詳細はドキュメントを参照してください。",
    });

    expect(md).toContain("アプリの最新リリースです。");
    expect(md).toContain("### ✨ 追加\n- 新しいマップモードを追加 (`a1b2c3d`)");
    expect(md).toContain("### 🛠️ 変更・改善\n- 読み込み速度を改善 (`b2c3d4e`)");
    expect(md).toContain("### 🐛 修正\n- 起動時のクラッシュを修正 (`c3d4e5f`)");
    expect(md).toContain("### 🗑️ 削除\n- 旧設定ファイルを削除 (`2222222`)");
    expect(md).not.toContain("CI 設定を調整");
    expect(md).not.toContain("依存関係を更新");
    expect(md).not.toContain("1.0.2");
    expect(md).not.toContain("temp");
    expect(md).not.toContain("Init");
    expect(md).not.toContain("作業途中");
    expect(md).not.toContain("WIP");
    expect(md).not.toContain("### 📝 その他");
    expect(md).toContain("詳細はドキュメントを参照してください。");
  });
});

describe("releaseNotes: resolvePreviousStableTag", () => {
  test("安定版タグに対してプレリリースを飛ばし直前の安定版タグを返す", () => {
    const tags = ["v1.4.0", "v1.4.0-pre.2", "v1.4.0-pre.1", "v1.3.2", "v1.3.1"];
    expect(resolvePreviousStableTag("v1.4.0", tags)).toBe("v1.3.2");
    expect(resolvePreviousStableTag("v1.4.0-pre.2", tags)).toBeNull();
  });

  test("対象タグより上位の安定版タグが混在していても誤採用せず下位タグのみを候補とする", () => {
    const tags = [
      "v2.0.0",
      "v1.5.0",
      "v1.4.0",
      "v1.4.0-preview.1",
      "v1.3.2",
      "v1.3.1",
    ];
    expect(resolvePreviousStableTag("v1.4.0", tags)).toBe("v1.3.2");
    expect(resolvePreviousStableTag("v1.0.0", ["v2.0.0", "v1.0.0"])).toBeNull();
  });
});

describe("releaseNotes: Git 連携回帰テスト", () => {
  test("2 回目以降の安定版タグは途中の pre タグで分断せず直前の安定版からの全差分を合算する", () => {
    const dir = createTempRepo();
    try {
      const commit = (file: string, msg: string, tag?: string) => {
        writeFileSync(path.join(dir, file), `${msg}\n`, "utf8");
        runGitIn(dir, ["add", file]);
        runGitIn(dir, ["commit", "-m", msg]);
        if (tag) runGitIn(dir, ["tag", "-a", tag, "-m", tag]);
      };
      commit("a.txt", "Add: 初版の機能", "v1.0.0");
      commit("b.txt", "Add: 次版の機能その1");
      commit("c.txt", "Init:", "v1.1.0-pre.1");
      commit("d.txt", "Fix: 次版の不具合修正");
      commit("e.txt", "Temp: 作業途中", "v1.1.0-pre.2");
      commit("f.txt", "Change: 次版の仕上げ");
      commit("g.txt", "Dev: バージョンを v1.1.0 へ更新", "v1.1.0");

      const notes = generateReleaseNotesFromGit({ cwd: dir, tag: "v1.1.0" });
      expect(notes).toContain("次版の機能その1");
      expect(notes).toContain("次版の不具合修正");
      expect(notes).toContain("次版の仕上げ");
      expect(notes).not.toContain("初版の機能");
      expect(notes).not.toContain("作業途中");
      expect(notes).not.toContain("Init");
      expect(notes).not.toContain("バージョンを");

      // プレリリースタグは直前タグ（pre を含む）からの差分のみ
      const preNotes = generateReleaseNotesFromGit({
        cwd: dir,
        tag: "v1.1.0-pre.2",
      });
      expect(preNotes).toContain("次版の不具合修正");
      expect(preNotes).not.toContain("次版の機能その1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("初回安定版タグ (v1.0.0) は直前 pre タグへフォールバックせず全履歴を含める", () => {
    const dir = createTempRepo();
    try {
      writeFileSync(path.join(dir, "a.txt"), "1\n", "utf8");
      runGitIn(dir, ["add", "a.txt"]);
      runGitIn(dir, ["commit", "-m", "Add: プレリリース第1弾の機能"]);
      runGitIn(dir, ["tag", "-a", "v1.0.0-pre.1", "-m", "pre.1"]);

      writeFileSync(path.join(dir, "b.txt"), "2\n", "utf8");
      runGitIn(dir, ["add", "b.txt"]);
      runGitIn(dir, ["commit", "-m", "Fix: プレリリース第2弾の修正"]);
      runGitIn(dir, ["tag", "-a", "v1.0.0-pre.2", "-m", "pre.2"]);

      writeFileSync(path.join(dir, "c.txt"), "3\n", "utf8");
      runGitIn(dir, ["add", "c.txt"]);
      runGitIn(dir, ["commit", "-m", "Dev: バージョンを v1.0.0 へ更新"]);
      runGitIn(dir, ["tag", "-a", "v1.0.0", "-m", "Release v1.0.0"]);

      const notes = generateReleaseNotesFromGit({ cwd: dir, tag: "v1.0.0" });
      expect(notes).toContain("プレリリース第1弾の機能");
      expect(notes).toContain("プレリリース第2弾の修正");
      expect(notes).not.toContain("バージョンを v1.0.0 へ更新");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("本文が空のとき CLI は 0 バイトを出力する（[ ! -s ] 判定互換）", () => {
    const dir = createTempRepo();
    try {
      writeFileSync(path.join(dir, "a.txt"), "1\n", "utf8");
      runGitIn(dir, ["add", "a.txt"]);
      runGitIn(dir, ["commit", "-m", "Dev: 内部設定のみ追加"]);
      runGitIn(dir, ["tag", "-a", "v1.0.0", "-m", "Release v1.0.0"]);

      const scriptPath = path.resolve(
        import.meta.dir,
        "..",
        "src",
        "releaseNotes.ts",
      );
      const proc = Bun.spawnSync(
        ["bun", "run", scriptPath, "--cwd", dir, "--tag", "v1.0.0"],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(proc.exitCode).toBe(0);
      expect(proc.stdout.byteLength).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--prev-tag=--output=... 等の Git オプション注入を拒否しファイル生成を遮断する", () => {
    const dir = createTempRepo();
    const pwnFile = path.join(dir, "pwn.txt");
    try {
      writeFileSync(path.join(dir, "a.txt"), "1\n", "utf8");
      runGitIn(dir, ["add", "a.txt"]);
      runGitIn(dir, ["commit", "-m", "Add: 初期機能"]);

      expect(() =>
        runReleaseNotesCli(["--cwd", dir, `--prev-tag=--output=${pwnFile}`]),
      ).toThrow(/不正な --prev-tag/);
      expect(() =>
        runReleaseNotesCli(["--cwd", dir, `--tag=--output=${pwnFile}`]),
      ).toThrow(/不正な --tag/);
      expect(() =>
        generateReleaseNotesFromGit({
          cwd: dir,
          prevTag: `--output=${pwnFile}`,
        }),
      ).toThrow(/不正な --prev-tag/);
      expect(existsSync(pwnFile)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
