# AGENTS.md — ANKRED Toolkit Dev (`@ankred/toolkit-dev`)

## 1. 共通規約の参照（作業開始前に必読）

本リポジトリでは、ワークスペース先頭の共通フォルダ `ankred-handler-one`（ローカル並列配置時のみ参照）の以下ルールを適用する。
※個別ルールと競合する場合は、本ファイルおよび本リポジトリ内の仕様書を優先する。

- 行動・運用ルール: `../ankred-handler-one/COMMON_AGENTS.md`（ローカル並列配置時のみ参照）
- 共通コーディング規約: `../ankred-handler-one/standards/common.md`（ローカル並列配置時のみ参照）
- 適用スタック規約:
  - `../ankred-handler-one/standards/stack-bun-lib.md`（ローカル並列配置時のみ参照）

※単体リポジトリのみを開いており `../ankred-handler-one/` が存在しない場合は、本ファイルと [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md) に従って作業すること。

## 2. プロジェクト概要・固有ドキュメント

**ANKRED Toolkit Dev (`@ankred/toolkit-dev`)** は、ANKRED の全プロジェクトで共通利用する開発自動化ツールキット（SemVer リリース自動化・CHANGELOG / リリースノート生成・AI コンテキスト出力・Vite メタ／README 安全注入）。

- 導入ガイド・使い方: [`README.md`](./README.md)
- 開発者向けガイド: [`README/DEVELOPMENT.md`](./README/DEVELOPMENT.md)
- 固有コーディング規約: [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md)

## 3. リポジトリ固有の境界制約

- **外部ランタイム依存ゼロの維持**: `dependencies` に外部パッケージを追加せず、Bun および Node 標準モジュールのみで実装する。
- **Node/Bun 互換サブパスの維持**: `./vite` および `./readme` サブパスは Node.js 環境（Vite 設定ローダー・VS Code 拡張等）から直接読み込まれるため、`Bun.` グローバル依存を持ち込まず、`dist/vite.js`, `dist/vite.d.ts`, `dist/readme.js`, `dist/readme.d.ts` を `bun run build:exports` で最新同期してコミットする。
- **汎用性の維持**: 特定プロダクト固有のパス・文言・コマンドをハードコードしない。プロジェクト固有の挙動はすべて `package.json#toolkitDev` / `toolkit-dev.config.json` または CLI オプション経由で差し込む設計とする。
- **後方互換性**: 下流リポジトリの CI や `package.json` から `ank-release` / `ank-release-notes` / `ank-changelog` / `ank-context` / `ank-ci-release` / `ank-dev` として呼び出されるため、フラグ名や終了コード仕様を破壊変更する場合は事前に影響範囲を確認する。
- **プレリリース隔離の厳守**: `ci-release` / `assert-stable` による多層防御を維持し、プレリリース版（`-pre.*` 等）が正式版レジストリ（npm / crates.io）や GitHub Release の Latest へ混入する経路を一切許容しない。
- **ブランチ運用（`prime` 直コミット／直 push 禁止）**: 日常の開発・修正は `develop` ブランチへ集約し、全検証ゲート通過後に `origin/develop` へ push する。完成後に `develop` → `prime` の Pull Request を発行する。バージョンバンプ・`ank-release` 実行・タグ作成は開発者（司令）が実施し、エージェントは自動実行しない。

## 4. 検証ゲート（完了報告前に必須実行）

コードを変更したら、完了報告前に以下がエラー・警告ゼロで通過することを確認する：

- Node 互換 ESM 出力同期（`src/vite.ts` / `src/commitHistory.ts` / `src/readme.ts` / `src/buildExports.ts` 変更時）: `bun run build:exports`（`bun run check` にも内包）
- 型・フォーマットチェック: `bun run check`（CI 同等検証: `bun run check:ci`）
- ユニットテスト: `bun test`

## 5. コミット規約

コミットメッセージの先頭には次の 5 種の接頭辞のみを使用する（`README/CHANGELOG.md`・リリースノートの自動分類に使われる）。

| 接頭辞    | 用途                                                                                       | 履歴・リリースノート |
| :-------- | :----------------------------------------------------------------------------------------- | :------------------- |
| `Add:`    | 機能・コマンド・オプションの追加                                                           | 掲載する             |
| `Change:` | 既存の仕様・出力・挙動の変更                                                               | 掲載する             |
| `Fix:`    | 不具合の修正                                                                               | 掲載する             |
| `Remove:` | 機能・設定・互換レイヤーの削除                                                             | 掲載する             |
| `Dev:`    | 利用者から見た挙動が変わらない変更（テスト・リファクタ・ドキュメント・CI・バージョン更新） | 掲載しない           |

- `Add:` / `Change:` / `Fix:` / `Remove:` の 1 行目には関数名・ファイル名・技術用語を書かず、使う人から見た変化を平易な日本語で書く。技術的な詳細は PR 本文に記載する。
- `Dev:` も後から `git log` で意図が分かる平易な日本語で書く。
