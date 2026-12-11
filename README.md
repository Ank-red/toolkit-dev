# ANKRED Toolkit Dev (`@ankred/toolkit-dev`)

![ANKRED Toolkit Dev 概要](./README/img/overview.svg)

ANKRED の各プロジェクト（Web / SvelteKit / Tauri / Bun CLI・ライブラリ / Pure Rust クレート）で共通利用できる、外部ランタイム依存ゼロの開発自動化ツールキットです。
SemVer リリース自動化・変更履歴生成・AI コンテキスト出力に加え、Node.js / Bun の両環境から直接読み込める Vite メタ情報＆安全 README HTML 注入ヘルパーを提供します。

## 提供機能

| コマンド / サブパス                                      | 役割                                                                                                                                                                               |
| :------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ank-release` (`@ankred/toolkit-dev/release`)            | SemVer バージョン一括更新（`package.json` / `src-tauri/tauri.conf.json` / `Cargo.toml` / `Cargo.lock` 自動検出）・事前検証ゲート・失敗時ロールバック・CHANGELOG 連動更新・タグ作成 |
| `ank-release-notes` (`@ankred/toolkit-dev/releaseNotes`) | Git コミット履歴からのリリースノート自動分類・安定版タグ範囲自動解決・プレリリースチャネル判定                                                                                     |
| `ank-changelog` (`@ankred/toolkit-dev/changelog`)        | 外部バイナリ不要の `README/CHANGELOG.md` 自動生成およびタグ単位構造化履歴パーサー                                                                                                  |
| `ank-context` (`@ankred/toolkit-dev/context`)            | AI コンテキスト用 Markdown 集約出力（256KB サイズ上限ガード・機密ファイル自動除外・除外パターン対応）                                                                              |
| `ank-update` (`@ankred/toolkit-dev/update`)              | 自社 Git 依存（`package.json`・`Cargo.toml`・`.github/workflows`）の `#prime` 追従統一＋ロックファイル最新化・失敗時ロールバック                                                   |
| `@ankred/toolkit-dev/vite` _(Node/Bun 互換 ESM)_         | `vite.config.ts` 向け `__APP_*__` メタ情報・`__APP_CHANGELOG__`・`__APP_README_HTML__` / `__APP_README_TOC__` 共通注入ヘルパー                                                     |
| `@ankred/toolkit-dev/readme` _(Node/Bun 互換 ESM)_       | ルート `README.md` の安全 HTML 変換・XSS / 危険 URL 遮断・見出し目次（TOC）自動抽出・相対画像ベース URL 解決ヘルパー                                                               |
| `ank-dev`                                                | 上記 CLI を束ねる統合ルーター（`ank-dev <release\|release-notes\|changelog\|context\|update>`）                                                                                    |

## 導入ガイド（`package.json`）

```json
{
  "devDependencies": {
    "@ankred/toolkit-dev": "github:Ank-red/toolkit-dev#v1.0.0-pre.7"
  },
  "scripts": {
    "update": "ank-update",
    "context": "ank-context",
    "changelog": "ank-changelog",
    "release:patch": "ank-release patch",
    "release:minor": "ank-release minor",
    "release:major": "ank-release major",
    "release:pre": "ank-release pre",
    "release:r": "ank-release release"
  }
}
```

### プロジェクト固有設定（`package.json#toolkitDev` または `toolkit-dev.config.json`）

```json
{
  "toolkitDev": {
    "release": {
      "changelogFile": "README/CHANGELOG.md",
      "preflightBefore": [["bun", "run", "build:bridge"]]
    },
    "context": {
      "outputFile": "context_my-app.md",
      "maxFileSizeKb": 256,
      "extraIgnore": ["public/map/"],
      "ignoreBasenames": ["shots_grid.json"]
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

### 依存更新 (`ank-update`)

自社リポジトリ（`Ank-red`）への Git 依存を、次のとおり `prime` ブランチ追従へ統一してからロックファイルを最新化します。

- `package.json`: `github:Ank-red/<repo>#<任意の参照>` / `git+https://github.com/Ank-red/<repo>...` → `github:Ank-red/<repo>#prime`
- `Cargo.toml`（`src-tauri/Cargo.toml` 優先）: `git = "https://github.com/Ank-red/..."` の `tag` / `rev` / `branch` → `branch = "prime"`（参照指定が無い場合は追加）
- `.github/workflows/*.yml`: `github:Ank-red/<repo>#<参照>` → `#prime`

`bun update` / `cargo update` のいずれかが失敗した場合は、書き換えたマニフェスト・ワークフローと `bun.lock` / `Cargo.lock` を実行前の内容へ戻してからエラー終了します。

```bash
ank-update                 # 自社依存の #prime 統一 + bun update / cargo update（外部依存も最新化）
ank-update --dry-run       # 変更せず変更予定と実行予定コマンドのみ確認
ank-update --internal-only # 自社依存のみ prime の最新 HEAD へ更新（外部依存のバージョンは据え置き）
```

### バージョン更新のコマンド早見表

| 現在              | コマンド                  | 結果          |
| :---------------- | :------------------------ | :------------ |
| `1.0.0-pre.3`     | `ank-release pre`         | `1.0.0-pre.4` |
| `1.3.2-pre.6`     | `ank-release minor --pre` | `1.4.0-pre.1` |
| `0.1.1-pre.3`     | `ank-release major --pre` | `1.0.0-pre.1` |
| `1.0.0-pre.4`     | `ank-release patch`       | `1.0.0`       |
| `1.0.0`（未タグ） | `ank-release release`     | タグ `v1.0.0` |

- `--pre` は `major` / `minor` / `patch` の繰り上げ先を `-<識別子>.1` のプレリリースとして開始します（識別子は `--pre-tag` → 現在の識別子 → `pre` の順）。
- `package.json`・`src-tauri/tauri.conf.json`・`Cargo.toml`・`Cargo.lock`・`README/CHANGELOG.md` を一括で更新し、`Dev: バージョンを vX へ更新` コミットを作成します。PR 経由で進める場合は `--no-push` を付けます。

### リリースノートの範囲とノイズ除外

- 安定版タグ（`vX.Y.Z`）のリリースノートは、途中の `-pre.*` タグで分断せず、直前の安定版タグからの全差分を合算します（初回の安定版は全履歴）。
- プレリリースタグは直前のタグからの差分のみを掲載します。
- `Dev:` などの内部向けプレフィックスと、`Init` / `Init:` / `Initial commit` / `Temp` / `WIP` 単体のコミットは掲載しません。

### PR マージ連携の自動プレリリース

作業ブランチ上で `bun run release:pre -- --no-push`（`ank-release pre --no-push`）を実行してバージョン更新コミットを作成し、Pull Request を `prime` へマージすると、GitHub Actions（`.github/workflows/release.yml`）が未タグのプレリリースを自動検知し、検証通過後に注釈付きタグ作成・push・GitHub Release（`--prerelease`）公開までを自動完走します。

### Pure Rust クレートでの利用

`package.json` を持たない Rust 単体リポジトリでも、`--cwd` 指定またはカレントディレクトリから直接実行できます：

```bash
bun run ../toolkit-dev/tools/release.ts pre --dry-run
```

## ドキュメント・変更履歴

- 内部開発者向けガイド（ビルド・テスト・リリース運用）: [`README/DEVELOPMENT.md`](./README/DEVELOPMENT.md)
- 固有コーディング規約: [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md)
- 更新履歴: [`README/CHANGELOG.md`](./README/CHANGELOG.md)

## ライセンス

本プロジェクトは [GNU General Public License v3.0 (`GPL-3.0-only`)](./LICENSE) の下で公開されています。

Copyleft 🄯 ANKRED All Rights Reversed.
