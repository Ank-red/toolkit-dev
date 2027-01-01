# AGENTS.md — ANKRED Toolkit Dev (`@ankred/toolkit-dev`)

## 1. 共通規約の参照

作業開始前に以下の共通規約を確認すること（ローカル並列配置時のみ参照。単体配置時は本ファイルに従う）。

- `../ankred-handler-one/README/agents.md`（ローカル並列配置時のみ参照）
- `../ankred-handler-one/README/common.md`（ローカル並列配置時のみ参照）

## 2. プロジェクト概要・構成

**ANKRED Toolkit Dev (`@ankred/toolkit-dev`)** は、ANKRED の全プロジェクトで共通利用する開発自動化ツールキット（Public / `MPL-2.0`）。統合検証ゲート（`ank-check`）・統合整形（`ank-fmt`）・リポジトリ構造一覧（`ank-files`）・宣言的エラー契約／スキーマ基盤（`./contract`, `./schema`）・SemVer リリース自動化・CHANGELOG / リリースノート生成・Vite メタ／README 安全注入・Svelte パッケージビルド＆検証・セキュリティ／暗号／CSS サニタイズ基盤を提供する（利用者向けガイド: [`README.md`](./README.md)）。

- `cli.ts`: 統合 CLI ルーター（`ank-dev <check|fmt|files|release|release-notes|changelog|ci-release|assert-stable|architecture|verify>`）
- `index.ts`: ライブラリ利用向けの一括再エクスポート窓口
- `src/*.ts`: コアモジュール群（`check.ts`, `fmt.ts`, `files.ts`, `lintConfig.ts`, `svelteLint.ts`, `contract.ts`, `schema.ts`, `semver.ts`, `cliArgs.ts`, `config.ts`, `processRunner.ts`, `repoFs.ts`, `securityPolicy.ts`, `commitHistory.ts`, `changelog.ts`, `versionFiles.ts`, `fileSnapshot.ts`, `release.ts`, `releaseGit.ts`, `ciRelease*.ts`, `releaseNotes.ts`, `architecture*.ts`, `testing.ts`, `security.ts`, `crypto.ts`, `sanitizeCss.ts`, `readme*.ts`, `vite.ts`, `packageVerify.ts`, `svelteExports.ts`, `buildExports.ts`, `verify*.ts`, `env.d.ts`）
- `dist/`: Node.js / ブラウザ環境から直接読み込まれる公開 ESM 成果物（`vite`, `readme`, `markdown`, `security`, `crypto`, `sanitizeCss`, `contract`, `schema` の `.js` + `.d.ts` と `env.d.ts`、Git 追跡対象）
- `tests/*.test.ts`: 単体テスト・セキュリティ検証・`dist/` 同期検証・一時 Git リポジトリ回帰テスト

## 3. リポジトリ固有の境界制約

- **公開ランタイムサブパスの外部依存ゼロ**: `dist/` で公開するランタイム・ビルド補助サブパス（`./vite`・`./readme`・`./markdown`・`./security`・`./crypto`・`./sanitizeCss`・`./contract`・`./schema`）は外部パッケージへ一切依存せず、Bun・Node・Web 標準 API のみで実装する（`dependencies` には開発時の静的解析・型定義生成用の AST / Svelte Linter パーサのみを保持する）。
- **Node/Bun 互換サブパスの維持**: `./vite`・`./readme`・`./markdown`・`./security`・`./crypto`・`./sanitizeCss`・`./contract`・`./schema` およびその依存モジュール（`src/readmeInline.ts`, `src/commitHistory.ts`, `src/semver.ts`）では `Bun.` グローバルを使用しない（さらに `./markdown` はブラウザ／Worker 安全のため `node:*` も使用しない）。変更時は必ず `bun run fmt`（または `bun run build:exports`）で `dist/` を最新同期してコミットする。
- **汎用性と設定注入**: 特定プロダクト固有のパス・文言・コマンドをハードコードせず、すべて `package.json#toolkitDev` / `toolkit-dev.config.json` または CLI オプション経由で差し込む。
- **後方互換性とマルチ環境安全**: 下流 CI・`package.json` から呼ばれる CLI 名（`ank-release` 等）・フラグ・終了コードを破壊しない。Web / Tauri / Bun ライブラリ / Pure Rust クレート（Cargo Workspace 含む）で安全に動作し、Windows（CRLF・`\`）と Linux CI（LF・`/`）の両方で改行・パス・`cwd`・`--` 終端を揃える。
- **プレリリース隔離の厳守**: `ci-release` / `assert-stable` による多層防御を維持し、プレリリース版（`-pre.*` 等）が npm / crates.io や GitHub Release の Latest へ混入する経路を許容しない。

## 4. 検証コマンド

コード変更後は、完了報告前に以下がエラー・警告ゼロで通過することを確認する：

- 公開成果物同期・フォーマット整形: `bun run fmt`
- 統合検証ゲート（`dist/` 同期確認・型・Bun ネイティブ Lint・未使用コード・フォーマット確認・規約機械検証）: `bun run check`
- ユニットテスト: `bun test`
