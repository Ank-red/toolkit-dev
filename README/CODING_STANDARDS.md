# ANKRED Toolkit Dev (`@ankred/toolkit-dev`) 固有コーディング規約

本プロジェクト（ANKRED 共通開発自動化ツールキット）に固有のモジュール構成・互換性・クロスプラットフォーム規約を定めます。

## 適用する共通規約

共通の運用ルールおよび Bun / TypeScript ライブラリの基本原則は、以下を参照してください（いずれもリポジトリルート基準・ローカル並列配置時のみ参照）：

- 全プロジェクト共通規約: `../ankred-handler-one/standards/common.md`（ローカル並列配置時のみ参照）
- Bun / TypeScript ライブラリ規約: `../ankred-handler-one/standards/stack-bun-lib.md`（ローカル並列配置時のみ参照）

---

## 1. ディレクトリ構成と責務（toolkit-dev 固有）

- `cli.ts`: 統合 CLI ルーター（`ank-dev <release|release-notes|changelog|context|update>`）。
- `index.ts`: ライブラリ利用向けの一括再エクスポート窓口。
- `tools/`:
  - `semver.ts`: SemVer パース・比較・プレリリース識別子検証の共通コア層（純粋 TypeScript・`Bun.` 非依存）。
  - `cliArgs.ts`: 全 CLI ツール共通の厳格な引数パーサ（未知フラグ検知・`--flag=value` 対応・値欠落検知）。
  - `config.ts`: `package.json#toolkitDev` および `toolkit-dev.config.json` の読み込み・マージ。
  - `changelog.ts`: Git 履歴からのバージョン履歴パーサー・`README/CHANGELOG.md` 生成（`ank-changelog`）。
  - `release.ts`: SemVer 計算、対象ファイル自動検出（`package.json` / `src-tauri/tauri.conf.json` / `Cargo.toml` / `Cargo.lock`）、安全なパス検証、事前/事後検証ゲート、Git コミット・タグ作成・push（`ank-release`）。
  - `releaseNotes.ts`: Git ログからのリリースノート分類生成・明示プレリリースチャネル判定（`ank-release-notes`）。
  - `context.ts`: AI コンテキスト用 Markdown 集約・サイズ上限ガード・除外判定（`ank-context`）。
  - `update.ts`: 自社 Git 依存の `#prime` 追従統一およびロックファイル・外部依存の更新（`ank-update`）。
  - `readme.ts`: ルート `README.md` の安全 HTML 変換・XSS 遮断・目次（TOC）抽出ヘルパー（純粋 Node/Bun 互換）。
  - `viteChangelog.ts`: `node:child_process` の `spawnSync` のみで完結する `vite.ts` 用軽量変更履歴コレクタ（`Bun.` 非依存）。
  - `vite.ts`: `vite.config.ts` 向け `__APP_*__` メタ情報・`__APP_CHANGELOG__`・`__APP_README_HTML__` / `__APP_README_TOC__` 注入ヘルパー（純粋 Node/Bun 互換）。
  - `buildExports.ts`: `tools/vite.ts` および `tools/readme.ts` から `dist/` 配下の Node 互換 ESM `.js` + 型定義 `.d.ts` を生成するビルダー。
- `dist/`: Node.js 環境から直接 import される公開 ESM 成果物（`vite.js`, `vite.d.ts`, `readme.js`, `readme.d.ts`）。Git 追跡対象とし、テストでソースとの同期一致を常時検証する。
- `tests/`: 各ツールの純粋ロジック、XSS・パストラバーサル防御、`dist/` 同期検証、および一時 Git リポジトリを用いた回帰テスト。

---

## 2. プロジェクト固有ルール

- **ゼロランタイム依存**: 全リポジトリへ軽量に導入できるよう、ランタイム `dependencies` は持たない（`devDependencies` の `@types/bun` のみ）。
- **Node/Bun 互換サブパス規約（`./vite`・`./readme`）**:
  - `tools/readme.ts`, `tools/viteChangelog.ts`, `tools/vite.ts` では `Bun.` グローバル API を一切使用せず、`node:*` 標準モジュールのみで実装する。
  - `package.json#exports` の `./vite` および `./readme` は `dist/*.js`（`types`: `dist/*.d.ts`）を指し、変更時は必ず `bun run build:exports` を実行して `dist/` を同期コミットする。
- **マルチプロジェクト種別対応**: Web / Tauri / Bun ライブラリ / Pure Rust クレート（`package.json` なし・Cargo Workspace 含む）のいずれでも動作するよう、設定ファイルと `Cargo.lock` の存在を自動検出し、`git ls-files --error-unmatch --` で Git 追跡対象外のファイルを誤ってステージングしない。
- **クロスプラットフォーム安全**: Windows（CRLF・`\` パス区切り）と Linux CI（LF・`/`）の両方で同一動作するよう、改行分割は `/\r?\n/`、パス比較は `/` 正規化、サブプロセス実行は明示的 `cwd` 指定および `--` オプション終端付与を徹底する。
