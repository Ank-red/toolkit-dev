# ANKRED Toolkit Dev (`@ankred/toolkit-dev`) 固有コーディング規約

本プロジェクト（ANKRED 共通開発自動化ツールキット）に固有のモジュール構成・互換性・クロスプラットフォーム規約を定めます。

## 適用する共通規約

共通の運用ルールおよび Bun / TypeScript ライブラリの基本原則は、以下を参照してください：

- 全プロジェクト共通規約: [`../ankred-handler-one/standards/common.md`](../ankred-handler-one/standards/common.md)
- Bun / TypeScript ライブラリ規約: [`../ankred-handler-one/standards/stack-bun-lib.md`](../ankred-handler-one/standards/stack-bun-lib.md)

---

## 1. ディレクトリ構成と責務（toolkit-dev 固有）

- `cli.ts`: 統合 CLI ルーター（`ank-dev <release|release-notes|changelog|context|update>`）。
- `index.ts`: ライブラリ利用向けの一括再エクスポート窓口。
- `tools/`:
  - `semver.ts`: SemVer パース・比較・プレリリース識別子検証の共通コア層。
  - `cliArgs.ts`: 全 CLI ツール共通の厳格な引数パーサ（未知フラグ検知・`--flag=value` 対応・値欠落検知）。
  - `config.ts`: `package.json#toolkitDev` および `toolkit-dev.config.json` の読み込み・マージ。
  - `changelog.ts`: Git 履歴からのバージョン履歴パーサー・`README/CHANGELOG.md` 生成（`ank-changelog`）。
  - `release.ts`: SemVer 計算、対象ファイル自動検出（`package.json` / `src-tauri/tauri.conf.json` / `Cargo.toml` / `Cargo.lock`）、事前/事後検証ゲート、Git コミット・タグ作成・push（`ank-release`）。
  - `releaseNotes.ts`: Git ログからのリリースノート分類生成・明示プレリリースチャネル判定（`ank-release-notes`）。
  - `context.ts`: AI コンテキスト用 Markdown 集約・サイズ上限ガード・除外判定（`ank-context`）。
  - `update.ts`: Git タグ固定依存の最新互換タグ追従および外部依存更新（`ank-update`）。
  - `vite.ts`: `vite.config.ts` 向け `__APP_*__` メタ情報・`__APP_CHANGELOG__` 注入ヘルパー。
- `tests/`: 各ツールの純粋ロジックおよび一時 Git リポジトリを用いた回帰テスト。

---

## 2. プロジェクト固有ルール

- **ゼロランタイム依存**: 全リポジトリへ軽量に導入できるよう、ランタイム `dependencies` は持たない（`devDependencies` の `@types/bun` のみ）。
- **マルチプロジェクト種別対応**: Web / Tauri / Bun ライブラリ / Pure Rust クレート（`package.json` なし）のいずれでも動作するよう、設定ファイルの存在を自動検出し、`git ls-files --error-unmatch` で Git 追跡対象外のファイル（ライブラリクレートの `Cargo.lock` 等）を誤ってステージングしない。
- **クロスプラットフォーム安全**: Windows（CRLF・`\` パス区切り）と Linux CI（LF・`/`）の両方で同一動作するよう、改行分割は `/\r?\n/`、パス比較は `/` 正規化、サブプロセス実行は明示的 `cwd` 指定を徹底する。
