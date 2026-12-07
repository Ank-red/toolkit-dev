# ANKRED Toolkit Dev — 開発者向けガイド

本ドキュメントは、`@ankred/toolkit-dev` 本体の開発・ビルド・検証・リリース運用手順をまとめた内部開発者向けリファレンスです。
エンドユーザー／導入者向けの利用ガイドはルート [`README.md`](../README.md)、固有設計ルールは [`CODING_STANDARDS.md`](./CODING_STANDARDS.md) を参照してください。

---

## 1. 開発コマンド

```bash
bun install             # 依存関係（@types/bun）のインストール
bun run build:exports   # Node/Bun 互換 ESM (dist/vite.js, dist/readme.js + .d.ts) を再生成
bun run check           # 型チェック + 自動フォーマット（bun check --no-script && bun fmt）
bun run check:ci        # CI 同等検証（型チェック + フォーマット差分検査）
bun test                # ユニットテスト実行
bun run context         # AI コンテキスト用 Markdown 出力
```

---

## 2. Node/Bun 互換サブパス（`dist/`）の仕組みと同期ルール

下流リポジトリの `vite.config.ts` や IDE 言語サーバー（Node.js ベース）から `node_modules/@ankred/toolkit-dev` 配下を読み込むと、`.ts` ファイル直接参照で `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` が発生します。これを防ぐため、`package.json#exports` の `./vite` と `./readme` は生成済み ESM `.js` + `.d.ts` を公開しています。

- **ビルド元**:
  - `tools/vite.ts`（`tools/viteChangelog.ts` + `tools/readme.ts` を参照）
  - `tools/readme.ts`
- **生成先（Git コミット必須）**:
  - `dist/vite.js`, `dist/vite.d.ts`
  - `dist/readme.js`, `dist/readme.d.ts`
- **同期検証テスト**:
  - `tests/readmeAndViteExports.test.ts` が、`tools/buildExports.ts` の `buildNodeCompatibleExports(root, { write: false })` でメモリ上に再ビルドした結果とコミット済み `dist/` の一致、`Bun.` 参照ゼロ、`.ts` import ゼロを常時検証します。
  - ソース変更後に `bun run build:exports` を忘れると `bun test` が失敗する仕組みです。

---

## 3. リリース運用フロー

### プレリリース（推奨：PR マージ自動公開）

1. 機能ブランチで実装・`bun run build:exports`・`bun run check:ci`・`bun test` を通過させ、変更をコミットします。
2. クリーンツリー状態でプレリリースバージョンを更新します：
   ```bash
   bun run release:pre -- --no-push
   ```
   これにより `package.json` のバージョン更新と `README/CHANGELOG.md` の最新化コミットが作成されます。
3. 作業ブランチを push して `prime` 向け Pull Request を作成・マージします。
4. `prime` へのマージ時に `.github/workflows/release.yml` が自動起動し、`check:ci`・`bun test` 通過後に注釈付きタグ `vX.Y.Z-pre.N` の作成・push および GitHub Release（`--prerelease`）作成までを自動完走します。

### 安定版リリース（明示実行）

安定版（`vX.Y.Z`）は `prime` マージ時に自動公開されません。司令承認のうえで以下を実行します：

1. `bun run release:patch`（または `minor` / `major`）でバージョンを安定版へ更新
2. `bun run release:r` で注釈付きタグ `vX.Y.Z` を作成・push（`release.yml` の `tags: ["v*"]` トリガーで安定版 GitHub Release を公開）

### 手動再生成（`workflow_dispatch`）

GitHub Actions の `Release` ワークフローは `prerelease` 入力に `auto`（既定）／`true`／`false` を持ちます。既定の `auto` では直近タグ名に対して `ank-release-notes --check-prerelease` でチャネルを安全に自動判定するため、プレリリースタグが誤って安定版へ昇格することはありません。
