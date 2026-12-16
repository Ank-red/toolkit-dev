# ANKRED Toolkit Dev — 開発者向けガイド

本ドキュメントは、`@ankred/toolkit-dev` 本体の開発・ビルド・検証・リリース運用手順をまとめた内部開発者向けリファレンスです。
エンドユーザー／導入者向けの利用ガイドはルート [`README.md`](../README.md)、固有設計ルールは [`CODING_STANDARDS.md`](./CODING_STANDARDS.md) を参照してください。

---

## 1. 開発コマンド

```bash
bun install             # 依存関係（@types/bun）のインストール
bun run build:exports   # Node/Bun 互換 ESM (dist/vite.js, dist/readme.js + .d.ts) を再生成
bun run check           # dist 再生成 + 型チェック + 自動フォーマット
bun run check:ci        # CI 同等検証（型チェック + フォーマット差分検査）
bun test                # ユニットテスト実行
```

---

## 2. Node/Bun 互換サブパス（`dist/`）の仕組みと同期ルール

下流リポジトリの `vite.config.ts` や IDE 言語サーバー（Node.js ベース）から `node_modules/@ankred/toolkit-dev` 配下を読み込むと、`.ts` ファイル直接参照で `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` が発生します。これを防ぐため、`package.json#exports` の `./vite` と `./readme` は生成済み ESM `.js` + `.d.ts` を公開しています。

- **ビルド元**:
  - `src/vite.ts`（`src/commitHistory.ts` + `src/readme.ts` を参照）
  - `src/readme.ts`
- **生成先（Git コミット必須）**:
  - `dist/vite.js`, `dist/vite.d.ts`
  - `dist/readme.js`, `dist/readme.d.ts`
- **同期検証テスト**:
  - `tests/readmeAndViteExports.test.ts` が、`src/buildExports.ts` の `buildNodeCompatibleExports(root, { write: false })` でメモリ上に再ビルドした結果とコミット済み `dist/` の一致、`Bun.` 参照ゼロ、`.ts` import ゼロを常時検証します。
  - ソース変更後に `bun run build:exports` を忘れると `bun test` が失敗する仕組みです。

---

## 3. リリース運用フロー（統合 CI / リリース / npm 公開）

本リポジトリでは検証・タグ作成・GitHub Release・npm Trusted Publishing 公開のすべてを `.github/workflows/ci.yml` に一本化しています。

### 通常リリース（プレリリース / 安定版共通：PR マージ自動完走）

1. `develop` ブランチで実装・`bun run check`・`bun run check:ci`・`bun test` を通過させ、`origin/develop` へ push します。
2. 開発者の判断でクリーンツリー状態のバージョンを更新します：
   ```bash
   bun run release pre --no-push     # プレリリース（例: 1.0.1-pre.1）
   bun run release patch --no-push   # 安定版パッチ（例: 1.0.1）
   bun run release minor --no-push   # 安定版マイナー（例: 1.1.0）
   ```
   これにより `package.json` のバージョン更新と `README/CHANGELOG.md` の最新化コミットが作成されます。
3. `develop` → `prime` 向け Pull Request を作成・マージします。
4. `prime` へのマージ時に `.github/workflows/ci.yml` が起動し、`verify` ジョブ通過後に `release` ジョブ（`bun run ./cli.ts ci-release --npm`）が自動実行されます：
   - **既存タグあり**（バージョン未更新の `Dev:` マージ等）: スキップして正常終了します。
   - **未タグのプレリリース版**: 注釈付きタグ作成・push・GitHub Release（`--prerelease`）のみ実行し、**npm 公開は強制遮断**されます。
   - **未タグの安定版**: 注釈付きタグ作成・push・正式版 GitHub Release 作成に加え、npm レジストリ未公開であれば Node 24 OIDC（Trusted Publishing）で `npm publish --access public` を自動実行します（`prepublishOnly` でも `build:exports` と `assert-stable` を再検証）。

### 手動再実行（`workflow_dispatch`）

GitHub Actions の `CI & リリース` ワークフローは `prime` ブランチまたは `v*` タグに対して手動実行できます。`prerelease` 入力（既定 `auto`）に誤って `false` を指定しても、SemVer プレリリース版であれば `ci-release` が強制的に `true` へ上書きし、正式版への混入を防ぎます。
