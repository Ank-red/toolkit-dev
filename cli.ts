#!/usr/bin/env bun
/**
 * ANKRED 共通開発ツールキット統合 CLI ルーター (`ank-dev`)
 *
 * 使い方:
 *   ank-dev <release|release-notes|changelog|context|update> [引数...]
 */

import { runChangelogCli } from "./tools/changelog.ts";
import { runContextCli } from "./tools/context.ts";
import { runReleaseCli } from "./tools/release.ts";
import { runReleaseNotesCli } from "./tools/releaseNotes.ts";
import { runUpdateCli } from "./tools/update.ts";

function printHelp(): void {
  console.log(
    [
      "ANKRED Toolkit Dev (`@ankred/toolkit-dev`)",
      "",
      "使い方: ank-dev <サブコマンド> [オプション]",
      "",
      "サブコマンド:",
      "  release        SemVer バージョン更新・事前検証・Git タグ作成＆push",
      "  release-notes  Git コミット履歴からリリースノート生成／プレリリース判定",
      "  changelog      Git コミット履歴から README/CHANGELOG.md を生成",
      "  context        AI コンテキスト用 Markdown ファイル集約出力",
      "  update         自社依存の #prime 追従統一とロックファイル最新化",
      "",
      "個別コマンド:",
      "  ank-release / ank-release-notes / ank-changelog / ank-context / ank-update",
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
    case "update":
      runUpdateCli(rest);
      return;
    default:
      throw new Error(
        `未対応のサブコマンドです: ${sub}（release / release-notes / changelog / context / update を指定してください）`,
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
