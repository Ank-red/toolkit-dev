#!/usr/bin/env bun
/**
 * ANKRED 共通開発ツールキット統合 CLI ルーター (`ank-dev`)
 *
 * 使い方: ank-dev
 * <check|fmt|files|release|release-notes|changelog|context|ci-release|assert-stable|architecture|verify>
 * [引数...]
 */

import { runArchitectureCli } from "./src/architecture.ts";
import { runChangelogCli } from "./src/changelog.ts";
import { runCheckCli, runFmtCli } from "./src/check.ts";
import { runAssertStableCli, runCiReleaseCli } from "./src/ciRelease.ts";
import { runContextCli } from "./src/context.ts";
import { runFilesCli } from "./src/files.ts";
import { runReleaseCli } from "./src/release.ts";
import { runReleaseNotesCli } from "./src/releaseNotes.ts";
import { runVerifyCli } from "./src/verify.ts";

function printHelp(): void {
  console.log(
    [
      "ANKRED Toolkit Dev (`@ankred/toolkit-dev`)",
      "",
      "使い方: ank-dev <サブコマンド> [オプション]",
      "",
      "サブコマンド:",
      "  check          統合検証ゲート（型・svelte-check・bun lint・knip・bun fmt --check・verify・clippy）",
      "  fmt            統合フォーマッタ（build:exports・bun fmt・cargo fmt・ARCHITECTURE.md 同期）",
      "  files          機密パス除外付きリポジトリ構造・行数・公開シンボル一覧",
      "  release        SemVer バージョン更新・事前検証・Git タグ作成＆push",
      "  release-notes  Git コミット履歴からリリースノート生成／プレリリース判定",
      "  changelog      Git コミット履歴から README/CHANGELOG.md を生成",
      "  context        AI コンテキスト用 Markdown ファイル集約出力",
      "  ci-release     統合 CI リリース（タグ作成・GitHub Release・npm / crates.io 公開）",
      "  assert-stable  安定版 SemVer 検証ガード（プレリリース版の公開遮断）",
      "  architecture   リポジトリ走査による README/ARCHITECTURE.md 自動生成・差分検査",
      "  verify         共通規約・層方向・構造アンチパターン・ライセンス・A11y 機械検証",
      "",
      "個別コマンド:",
      "  ank-check / ank-fmt / ank-files / ank-release / ank-release-notes / ank-changelog / ank-context / ank-ci-release / ank-architecture / ank-verify",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const args = Bun.argv.slice(2);
  const sub = args[0];
  const rest = args.slice(1);

  if (!sub || sub === "--help" || sub === "-h") {
    printHelp();
    return;
  }

  switch (sub) {
    case "check":
      runCheckCli(rest);
      return;
    case "fmt":
      runFmtCli(rest);
      return;
    case "files":
      runFilesCli(rest);
      return;
    case "release":
      runReleaseCli(rest);
      return;
    case "release-notes":
      runReleaseNotesCli(rest);
      return;
    case "changelog":
      runChangelogCli(rest);
      return;
    case "context":
      await runContextCli(rest);
      return;
    case "ci-release":
      await runCiReleaseCli(rest);
      return;
    case "assert-stable":
      runAssertStableCli(rest);
      return;
    case "architecture":
      runArchitectureCli(rest);
      return;
    case "verify":
      runVerifyCli(rest);
      return;
    default:
      throw new Error(
        `未対応のサブコマンドです: ${sub}（check / fmt / files / release / release-notes / changelog / context / ci-release / assert-stable / architecture / verify を指定してください）`,
      );
  }
}

try {
  await main();
} catch (err) {
  console.error(
    `[ank-dev][エラー] ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}
