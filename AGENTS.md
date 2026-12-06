# AGENTS.md — ANKRED Toolkit Dev (`@ankred/toolkit-dev`)

## 1. 共通規約の参照（作業開始前に必読）

本リポジトリでは、ワークスペース先頭の共通フォルダ `ankred-handler-one`（並列パス `../ankred-handler-one/`）の以下ルールを適用する。
※個別ルールと競合する場合は、本ファイルおよび本リポジトリ内の仕様書を優先する。

- 行動・運用ルール: [`../ankred-handler-one/COMMON_AGENTS.md`](../ankred-handler-one/COMMON_AGENTS.md)
- 共通コーディング規約: [`../ankred-handler-one/standards/common.md`](../ankred-handler-one/standards/common.md)
- 適用スタック規約:
  - [`../ankred-handler-one/standards/stack-bun-lib.md`](../ankred-handler-one/standards/stack-bun-lib.md)

※単体リポジトリのみを開いており `../ankred-handler-one/` が存在しない場合は、本ファイルと [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md) に従って作業すること。

## 2. プロジェクト概要・固有ドキュメント

**ANKRED Toolkit Dev (`@ankred/toolkit-dev`)** は、ANKRED の全プロジェクトで共通利用する開発自動化ツールキット（SemVer リリース自動化・リリースノート生成・AI コンテキスト出力）。

- 使い方・設定リファレンス: [`README.md`](./README.md)
- 固有コーディング規約: [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md)

## 3. リポジトリ固有の境界制約

- **外部ランタイム依存ゼロの維持**: `dependencies` に外部パッケージを追加せず、Bun および Node 標準モジュールのみで実装する。
- **汎用性の維持**: Machirun 固有のパス・文言・コマンドをハードコードしない。プロジェクト固有の挙動はすべて `package.json#toolkitDev` / `toolkit-dev.config.json` または CLI オプション経由で差し込む設計とする。
- **後方互換性**: 下流リポジトリの CI や `package.json` から `ank-release` / `ank-release-notes` / `ank-context` / `ank-dev` として呼び出されるため、フラグ名や終了コード仕様を破壊変更する場合は事前に影響範囲を確認する。

## 4. 検証ゲート（完了報告前に必須実行）

コードを変更したら、完了報告前に以下がエラー・警告ゼロで通過することを確認する：

- 型・フォーマットチェック: `bun run check`（CI 同等検証: `bun run check:ci`）
- ユニットテスト: `bun test`
