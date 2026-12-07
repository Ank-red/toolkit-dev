# ANKRED Toolkit Dev (`@ankred/toolkit-dev`)

ANKRED の各プロジェクト（Web / Tauri / Bun CLI・ライブラリ / Pure Rust クレート）で共通利用できる開発自動化ツールキットです。
外部ランタイム依存を持たない純粋な Bun + TypeScript 実装で構成されています。

## 提供機能

| コマンド / サブパス                                      | 役割                                                                                                                                                                     |
| :------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ank-release` (`@ankred/toolkit-dev/release`)            | SemVer バージョン一括更新（`package.json` / `src-tauri/tauri.conf.json` / `Cargo.toml` / `Cargo.lock` 自動検出）・事前検証ゲート・CHANGELOG 連動更新・Git タグ作成＆push |
| `ank-release-notes` (`@ankred/toolkit-dev/releaseNotes`) | Git コミット履歴からのリリースノート自動分類・安定版タグ範囲自動解決・プレリリースチャネル判定                                                                           |
| `ank-changelog` (`@ankred/toolkit-dev/changelog`)        | 外部バイナリ不要の `README/CHANGELOG.md` 自動生成およびタグ単位構造化履歴パーサー                                                                                        |
| `ank-context` (`@ankred/toolkit-dev/context`)            | AI コンテキスト用 Markdown 集約出力（256KB サイズ上限ガード・機密ファイル自動除外・除外パターン対応）                                                                    |
| `ank-update` (`@ankred/toolkit-dev/update`)              | Git タグ固定依存（`github:Ank-red/<repo>#v...` / `Cargo.toml` の `tag = "v..."`）の最新互換タグ追従＋外部依存一括更新                                                    |
| `@ankred/toolkit-dev/vite`                               | `vite.config.ts` 向け `__APP_*__` メタ情報・`__APP_CHANGELOG__` 共通注入ヘルパー                                                                                         |
| `ank-dev`                                                | 上記すべてを束ねる統合 CLI ルーター（`ank-dev <release\|release-notes\|changelog\|context\|update>`）                                                                    |

## 導入例（`package.json`）

```json
{
  "devDependencies": {
    "@ankred/toolkit-dev": "github:Ank-red/toolkit-dev#v1.0.0-pre.4"
  },
  "scripts": {
    "update": "ank-update",
    "context": "ank-context",
    "release:patch": "ank-release patch",
    "release:minor": "ank-release minor",
    "release:major": "ank-release major",
    "release:pre": "ank-release pre",
    "release:r": "ank-release release"
  }
}
```

### プロジェクト固有設定（`package.json` の `toolkitDev` または `toolkit-dev.config.json`）

```json
{
  "toolkitDev": {
    "release": {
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

## 依存更新 (`ank-update`)

`package.json` の `github:<owner>/<repo>#v...` / `git+https://github.com/...#v...` や `Cargo.toml`（`src-tauri/Cargo.toml` 優先）の `git = "https://github.com/..."`, `tag = "v..."` を自動検出し、チャネル（安定版／プレリリース）とメジャー境界を守ったまま最新タグへ更新します。

```bash
ank-update                 # 自社タグ固定依存の最新化 + bun update / cargo update
ank-update --dry-run       # 変更せず更新予定のみ確認
ank-update --internal-only # 自社タグ固定依存のみ更新（外部依存は維持）
ank-update --pre           # 安定版タグからでもプレリリースタグを候補に含める
ank-update --major         # メジャーバージョンを跨ぐタグ更新を許可
```

## Pure Rust クレートでの利用

`package.json` を持たない Rust 単体リポジトリ（`toolkit-vr` 等）でも、`--cwd` またはカレントディレクトリから直接実行できます：

```bash
bun run ../toolkit-dev/tools/release.ts pre --dry-run
```

## 開発コマンド

```bash
bun install
bun run check       # 型チェック + 自動フォーマット
bun run check:ci    # 型チェック + フォーマット検証（書き込みなし）
bun run test        # ユニットテスト実行
bun run context     # AI コンテキスト用 Markdown 出力
```

## ライセンス

本プロジェクトは [GNU General Public License v3.0 (`GPL-3.0-only`)](./LICENSE) の下で公開されています。
