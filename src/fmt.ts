#!/usr/bin/env bun
/**
 * 統合フォーマッタ・公開成果物・設計書同期 CLI (`ank-fmt`)
 */

import { runFmtCli } from "./check.ts";

if (import.meta.main) {
  try {
    runFmtCli(Bun.argv.slice(2));
  } catch (err) {
    console.error(
      `[ank-fmt][エラー] ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
