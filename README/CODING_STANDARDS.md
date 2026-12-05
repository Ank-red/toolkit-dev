# ANKRED Toolkit Dev (`@ankred/toolkit-dev`) 固有コーディング規約

本プロジェクト（ANKRED 共通開発自動化ツールキット）に固有のモジュール構成・互換性・クロスプラットフォーム規約を定めます。

## 適用する共通規約

共通の運用ルールおよび Bun / TypeScript ライブラリの基本原則は、以下を参照してください：

- 全プロジェクト共通規約: [`../docs/standards/common.md`](../docs/standards/common.md)
- Bun / TypeScript ライブラリ規約: [`../docs/standards/stack-bun-lib.md`](../docs/standards/stack-bun-lib.md)

---

## 1. ディレクトリ構成と責務（toolkit-dev 固有）

- `cli.ts`: 統合 CLI ルーター（`ank-dev <release|release-notes|context>`）。
- `index.ts`: ライブラリ利用向けの一括再エクスポート窓口。
- `tools/`:
  - `config.ts`: `package.json#toolkitDev` および `toolkit-dev.config.json` の読み込み・マージ。
  - `release.ts`: SemVer 計算、対象ファイル自動検出（`package.json` / `src-tauri/tauri.conf.json` / `Cargo.toml` / `Cargo.lock`）、事前検証ゲート、Git コミット・タグ作成・push（`ank-release`）。
  - `releaseNotes.ts`: Git ログからのリリースノート分類生成・明示プレリリースチャネル判定（`ank-release-notes`）。
  - `context.ts`: AI コンテキスト用 Markdown 集約・サイズ上限ガード・除外判定（`ank-context`）。
- `tests/`: 各ツールの純粋ロジック（SemVer・Cargo.toml 置換・プレリリース判定・除外フィルタ等）のユニットテスト。

---

## 2. プロジェクト固有ルール

- **ゼロランタイム依存**: 全リポジトリへ軽量に導入できるよう、ランタイム `dependencies` は持たない（`devDependencies` の `@types/bun` のみ）。
- **マルチプロジェクト種別対応**: Web / Tauri / Bun ライブラリ / Pure Rust クレート（`package.json` なし）のいずれでも動作するよう、設定ファイルの存在を自動検出し、`git check-ignore` で `.gitignore` 対象ファイル（ライブラリクレートの `Cargo.lock` 等）を誤ってステージングしない。
- **クロスプラットフォーム安全**: Windows（CRLF・`\` パス区切り）と Linux CI（LF・`/`）の両方で同一動作するよう、改行分割は `/\r?\n/`、パス比較は `/` 正規化、サブプロセス実行は明示的 `cwd` 指定を徹底する。
