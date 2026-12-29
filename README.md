# ANKRED Toolkit Dev (`@ankred/toolkit-dev`)

![ANKRED Toolkit Dev 概要](./README/img/overview.svg)

ANKRED の各プロジェクト（Web / Astro / Tauri / Bun CLI・ライブラリ / Pure Rust クレート）で共通利用できる、外部ランタイム依存ゼロの開発自動化ツールキットです。
SemVer リリース自動化・変更履歴生成・AI コンテキスト出力に加え、Node.js / Bun の両環境から直接読み込める Vite メタ情報＆安全 README HTML 注入ヘルパーを提供します。

## 提供機能

| コマンド / サブパス                                        | 役割                                                                                                                                                                               |
| :--------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ank-check` (`@ankred/toolkit-dev/check`)                  | 読み取り専用の統合検証ゲート（`svelte-check`・`bun check`・Bun 1.5 ネイティブ `bun lint`・`knip`・`bun fmt --check`・`ank-verify`・`cargo fmt --check` / `cargo clippy` 自動判定） |
| `ank-fmt` (`@ankred/toolkit-dev/check`)                    | 書き込みモードの統合フォーマッタ（`build:exports`・`bun fmt`・`cargo fmt`・`README/ARCHITECTURE.md` 自動同期）                                                                     |
| `ank-files` (`@ankred/toolkit-dev/files`)                  | 機密パス・生成物を自動除外したリポジトリのレイヤー・行数・公開シンボル・先頭 doc 要約一覧 CLI                                                                                      |
| `ank-verify` (`@ankred/toolkit-dev/verify`)                | 共通規約・4 層単方向依存・断片化ファイル禁止・内部バレル禁止・State 衛生・テスト衛生・ライセンス・A11y 機械検証 CLI                                                                |
| `ank-architecture` (`@ankred/toolkit-dev/architecture`)    | TS / Rust ソース走査による `README/ARCHITECTURE.md`（クラス・型・公開関数・Mermaid 依存図）自動生成・差分検査                                                                      |
| `@ankred/toolkit-dev/contract` _(Node/Bun/Browser ESM)_    | 構造化エラーコード（`<層>_<DOMAIN>_<原因>`）・全件蓄積型 `AnkResult<T>`・`IssueCollector`・公称 `Brand<T, Label>` 型基盤                                                           |
| `@ankred/toolkit-dev/schema` _(Node/Bun/Browser ESM)_      | 外部依存ゼロの宣言的データスキーマ・クランプ／トリム正規化・プロトタイプ汚染遮断・全フィールド一括エラー収集基盤                                                                   |
| `ank-release` (`@ankred/toolkit-dev/release`)              | SemVer バージョン一括更新（`package.json` / `src-tauri/tauri.conf.json` / `Cargo.toml` / `Cargo.lock` 自動検出）・事前検証ゲート・失敗時ロールバック・CHANGELOG 連動更新・タグ作成 |
| `ank-release-notes` (`@ankred/toolkit-dev/releaseNotes`)   | Git コミット履歴からのリリースノート自動分類・安定版タグ範囲自動解決・プレリリースチャネル判定                                                                                     |
| `ank-changelog` (`@ankred/toolkit-dev/changelog`)          | 外部バイナリ不要の `README/CHANGELOG.md` 自動生成およびタグ単位構造化履歴パーサー                                                                                                  |
| `ank-context` (`@ankred/toolkit-dev/context`)              | AI コンテキスト用 Markdown 集約出力（256KB サイズ上限ガード・機密ファイル自動除外・除外パターン対応）                                                                              |
| `ank-ci-release` (`@ankred/toolkit-dev/ciRelease`)         | 統合 CI リリース（注釈付きタグ自動作成・GitHub Release 公開・npm / crates.io 冪等公開・プレリリース隔離ガード）                                                                    |
| `@ankred/toolkit-dev/vite` _(Node/Bun 互換 ESM)_           | `vite.config.ts` 向け `__APP_*__` メタ情報・`__APP_CHANGELOG__`・`__APP_README_HTML__` 注入、Lightning CSS 標準設定、BeerCSS 外部フォント除去ヘルパー                              |
| `@ankred/toolkit-dev/env` _(アンビエント型定義)_           | `createAppDefines` が注入する `__APP_*__` グローバル定数群の共通型定義（`/// <reference types="@ankred/toolkit-dev/env" />` で利用）                                               |
| `@ankred/toolkit-dev/markdown` _(Browser/Worker/Node ESM)_ | `node:fs` 非依存の安全な Markdown → HTML・目次（TOC）変換・XSS / 危険 URL 遮断・見出し階層シフトヘルパー                                                                           |
| `@ankred/toolkit-dev/readme` _(Node/Bun 互換 ESM)_         | ルート `README.md` の安全読み込み・HTML 変換・見出し目次（TOC）自動抽出・相対画像ベース URL 解決ヘルパー                                                                           |
| `@ankred/toolkit-dev/security` _(Node/Bun/Browser ESM)_    | URL スキーム検証・SSRF（プライベート／ループバック／予約 IP）遮断・プロトタイプ汚染防御ヘルパー                                                                                    |
| `@ankred/toolkit-dev/crypto` _(Node/Bun/Browser ESM)_      | Web Crypto 標準の PBKDF2-HMAC-SHA-256 鍵導出・AES-256-GCM 認証付き暗号化・Base64URL・定数時間比較ヘルパー                                                                          |
| `@ankred/toolkit-dev/sanitizeCss` _(Node/Bun/Browser ESM)_ | カスタム CSS / トークンのインジェクション遮断・HTML `<script>` 内 JSON 安全シリアライズヘルパー                                                                                    |
| `@ankred/toolkit-dev/svelteExports`                        | Svelte 5 + TypeScript ライブラリの `dist/` ESM トランスパイル・`.d.ts` 生成共通ビルダー                                                                                            |
| `@ankred/toolkit-dev/packageVerify`                        | `dist/` 成果物とビルド結果の完全一致・`.ts` 参照 / `import type` / `<script lang="ts">` 残留ゼロ・`package.json` 公開ターゲット整合検証ヘルパー                                    |
| `@ankred/toolkit-dev/cssSort` / `./configSort`             | `.css` / `.svelte` / `.astro` の論理グループ順プロパティ整列、および `Cargo.toml` / `tsconfig.json`（JSONC 対応） / `knip.json` の自動ソートエンジン                               |
| `@ankred/toolkit-dev/testing`                              | Svelte 5 Runes テストローダー・Proxy トラップ・一時ディレクトリ追跡・ストレージ／`fetch` モックヘルパー                                                                            |
| `ank-dev`                                                  | 上記 CLI を束ねる統合ルーター（`ank-dev <check\|fmt\|files\|verify\|architecture\|release\|release-notes\|changelog\|context\|ci-release\|assert-stable>`）                        |

## 導入ガイド（`package.json`）

```json
{
  "devDependencies": {
    "@ankred/toolkit-dev": "^1.0.0"
  },
  "scripts": {
    "changelog": "ank-changelog",
    "release": "ank-release",
    "prepublishOnly": "bun run build:exports && ank-dev assert-stable"
  }
}
```

リリース時のサブコマンド（`patch` / `minor` / `major` / `pre` 等）は `bun run release patch --no-push` や `bun run release pre --no-push` のように引数で直接渡します。

ANKRED の各リポジトリでは、AI コンテキストの出力は `ankred-handler-one` の `bun run context <repo>` で一元的に行うため、個別の `"context"` スクリプトや `toolkitDev.context` 設定は追加しません。`ank-context` は単体での利用向けに引き続き提供します。

### プロジェクト固有設定（`package.json#toolkitDev` または `toolkit-dev.config.json`）

```json
{
  "toolkitDev": {
    "release": {
      "changelogFile": "README/CHANGELOG.md",
      "allowedBranches": ["prime", "lts/v*"],
      "preflightBefore": [["bun", "run", "build:bridge"]]
    },
    "releaseNotes": {
      "intro": "アプリの最新リリースです。",
      "footer": "### 📦 配布パッケージ\n* Windows / Linux"
    }
  }
}
```

## Vite 向けメタ情報・変更履歴・README 注入（`@ankred/toolkit-dev/vite`）

`@ankred/toolkit-dev/vite` はトランスパイル済み ESM（`dist/vite.js` + `dist/vite.d.ts`）で公開されており、`Bun.` グローバルへ一切依存しません。Node.js ベースの Vite 設定ローダーや VS Code 拡張（Svelte Language Server 等）でもエラーなくそのまま動作します。

```ts
import { createAppDefines } from "@ankred/toolkit-dev/vite";
import { defineConfig } from "vite";
import pkg from "./package.json";

export default defineConfig({
  define: createAppDefines({
    packageJson: pkg,
    includeChangelog: true,
    includeReadme: true,
    readmeImageBaseUrl:
      "https://raw.githubusercontent.com/Ank-red/my-app/prime",
  }),
});
```

`includeReadme: true` を指定すると、ルート `README.md` を安全に HTML 化した `__APP_README_HTML__` と目次配列 `__APP_README_TOC__` が自動で `define` へ注入されます。

### 共通アンビエント型定義（`@ankred/toolkit-dev/env`）

アプリの `src/app.d.ts` では、重複する `declare const __APP_*__` 宣言を書く代わりに次の 1 行を読み込むだけで、すべての注入定数と関連型（`AppChangelogRelease` / `AppFlatCommitEntry` / `AppReadmeTocItem` 等）が利用可能になります。

```ts
/// <reference types="@ankred/toolkit-dev/env" />
```

`changelogFormat: "flat"` を使用するアプリでは、`AnkredAppEnvOverrides` を宣言して `__APP_CHANGELOG__` の型だけを上書きできます。

```ts
/// <reference types="@ankred/toolkit-dev/env" />

interface AnkredAppEnvOverrides {
  changelog: AppFlatCommitEntry[];
}
```

## パッケージ公開物・`dist/` 同期検証（`@ankred/toolkit-dev/packageVerify`）

ビルド済み公開成果物（`dist/`）を同梱するライブラリでは、`verifyDistExportsSync` と `verifyPackageJsonFiles` を使ってテストを共通化できます。

```ts
import {
  verifyDistExportsSync,
  verifyPackageJsonFiles,
} from "@ankred/toolkit-dev/packageVerify";

verifyDistExportsSync({
  rootDir: REPO_ROOT,
  expectedFiles: await buildExports(REPO_ROOT, { write: false, format: true }),
});
verifyPackageJsonFiles({ rootDir: REPO_ROOT });
```

## 安全 README HTML 変換（`@ankred/toolkit-dev/readme`）

アプリ内ドキュメントやヘルプ画面でルート `README.md` を再利用したい場合は、`@ankred/toolkit-dev/readme` を単独で利用できます。

```ts
import {
  loadAndRenderAppReadme,
  renderSafeReadmeMarkdown,
} from "@ankred/toolkit-dev/readme";

const rendered = loadAndRenderAppReadme({
  cwd: process.cwd(),
  imageBaseUrl: "/docs-assets",
});
// rendered.title, rendered.html, rendered.toc

const preview = renderSafeReadmeMarkdown(
  "# ガイド\n\n> [!NOTE]\n> 安全に変換されます",
);
```

- 生 HTML タグ（`<script>`, `<img onerror>`, `<iframe>` 等）をすべて HTML エスケープして無害化
- `javascript:`, `vbscript:`, `data:`, `file:`, `blob:` およびプロトコル相対 `//`・上位脱出 `..` を遮断
- 見出しスラッグ重複回避付き TOC、可変長コードブロック、GFM テーブル、GitHub Alerts、タスクリストに対応

## 依存更新・自動プレリリース・Pure Rust 利用

### 依存更新

公開済みツールキット（`@ankred/toolkit-dev`・`@ankred/toolkit-ui`・`toolkit-vr` 等）は npm / crates.io レジストリの SemVer レンジ（`^1.0.0` / `"1.0"`）とロックファイル固定で管理します。依存更新は標準コマンドを直接実行します。

```bash
bun update                                          # JS/TS 依存および公開済み自社パッケージをまとめて最新化
bun update @ankred/toolkit-dev                      # 自社パッケージのみ最新化
cargo update --manifest-path src-tauri/Cargo.toml   # Rust 併用プロジェクトの Cargo.lock を最新化
```

### バージョン更新のコマンド早見表

| 現在              | コマンド                        | 結果                                  |
| :---------------- | :------------------------------ | :------------------------------------ |
| `1.0.0-pre.3`     | `bun run release pre --no-push` | `1.0.0-pre.4`（コミットのみ）         |
| `1.3.2-pre.6`     | `bun run release minor --pre`   | `1.4.0-pre.1`（コミット＆push）       |
| `0.1.1-pre.3`     | `bun run release major --pre`   | `1.0.0-pre.1`（コミット＆push）       |
| `1.0.0-pre.4`     | `bun run release patch`         | `1.0.0`（コミット＆push）             |
| `1.0.0-pre.3`     | `bun run release pre --tag`     | `1.0.0-pre.4`＋注釈付きタグ原子的送信 |
| `1.0.0`（未タグ） | `bun run release release`       | タグ `v1.0.0`（原子的 push）          |

- `--pre` は `major` / `minor` / `patch` の繰り上げ先を `-<識別子>.1` のプレリリースとして開始します（識別子は `--pre-tag` → 現在の識別子 → `pre` の順）。
- `--tag` はバージョン更新コミット作成後に注釈付きタグも即時作成します。`--no-push` 未指定時は `git push --atomic origin HEAD vX` でコミットとタグを原子的に push します（`release` サブコマンドとの併用は不可）。
- **リリース実行ブランチ制限（既定: `prime` / `lts/v<MAJOR>`）**: `ank-release` と `ank-dev ci-release` の双方が許可ブランチ以外（`develop` や作業ブランチ等）での実行を機械的に拒否します。安定版・プレリリース版（`-pre.*`）とも `prime` 上で実行し、旧メジャー保守版のみ対象 `lts/v<MAJOR>` ブランチ（該当メジャー `<MAJOR>.x.x` のみ許可）で実行します（独自ブランチ構成は `toolkitDev.release.allowedBranches` で上書き可能）。
- **通常の統合 CI 運用（1 回完結フロー）**: 日常変更を PR で `prime`（LTS は `lts/v<MAJOR>`）へマージした後、`prime` / `lts/v<MAJOR>` 上で `bun run release pre` や `bun run release patch` を実行・push すると、`ci-release` が自動でタグ作成・GitHub Release 公開・レジストリ公開まで完了するため、手動の `bun run release release` は不要です。
- 統合 CI を導入していない場合や既存コミットへ後からタグ付けする場合のみ `bun run release release` を使用してください（push 時はコミットとタグを `--atomic` で送信）。
- `package.json`・`src-tauri/tauri.conf.json`・`Cargo.toml`・`Cargo.lock`・`README/CHANGELOG.md` を一括で更新し、`Dev: バージョンを vX へ更新` コミットを作成します（確認のみ・ローカル留め置き時は `--no-push` を付けます）。

### リリースノートの範囲とノイズ除外

- 安定版タグ（`vX.Y.Z`）のリリースノートは、途中の `-pre.*` タグで分断せず、直前の安定版タグからの全差分を合算します（初回の安定版は全履歴）。
- プレリリースタグは直前のタグからの差分のみを掲載します。
- `Dev:` などの内部向けプレフィックスと、`Init` / `Init:` / `Initial commit` / `Temp` / `WIP` 単体のコミットは掲載しません。

### 統合 CI・リリース・レジストリ公開（`ci-release`）

PR マージ後の `prime`（または LTS 保守版は `lts/v<MAJOR>`）ブランチ上で `bun run release pre`（安定版は `bun run release patch` 等）を実行・push すると、統合ワークフロー（`.github/workflows/ci.yml`）が検証通過後に `ank-dev ci-release` を自動実行します。

- 未タグのバージョンを検知すると、注釈付きタグの作成・push・GitHub Release 公開までを一気通貫で完了します（既存タグ時はスキップ、`develop` 等の非許可ブランチからの発火は拒否）。
- **プレリリース隔離（4 層防御）**: `-pre.*` 等のプレリリース識別子を含むバージョンは、`prime` 上であっても `--prerelease=false` を無視して強制的に GitHub プレリリース扱いとなり、npm / crates.io への外部公開・本番デプロイを無条件で遮断します（`prepublishOnly` の `assert-stable` ガードも二重に保護）。
- **LTS 保護（`lts/v<MAJOR>`）**: メジャー番号不一致を遮断したうえで、GitHub Release は `make_latest=false`（`--latest=false`）・`deploy_target=none`（本番サイト非上書き）・npm は `--tag lts-v<MAJOR>` として現行 `Latest` を保護します。
- **安定版のみ自動公開**: 安定版（`X.Y.Z`）かつ未公開の場合のみ、npm（Trusted Publishing OIDC）または crates.io（`rust-lang/crates-io-auth-action@v1`）へ冪等に公開します。

### Pure Rust クレートでの利用

`package.json` を持たない Rust 単体リポジトリでも、`bunx @ankred/toolkit-dev@latest` またはローカルパスから直接実行できます：

```bash
bunx @ankred/toolkit-dev@latest release pre --dry-run
bunx @ankred/toolkit-dev@latest ci-release --crates --dry-run
```

## ドキュメント・変更履歴

- 開発規約・構成・検証コマンド: [`AGENTS.md`](./AGENTS.md)
- 更新履歴: [`README/CHANGELOG.md`](./README/CHANGELOG.md)

## ライセンス

本プロジェクトは [Mozilla Public License 2.0 (`MPL-2.0`)](./LICENSE) の下で公開されています。
