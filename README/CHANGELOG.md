# 更新履歴

## [1.6.1] - 2027-01-01

### 🐛 修正

- Svelte検査の一時ファイル除外による検査失敗を修正 ([`7057486`](https://github.com/Ank-red/toolkit-dev/commit/7057486))

## [1.6.0] - 2027-01-01

### ✨ 追加

- 画面部品の記述や公開設定・操作しやすさの自動チェックを追加 ([`060cdb6`](https://github.com/Ank-red/toolkit-dev/commit/060cdb6))

### 🛠️ 変更・改善

- 設計構成図の自動出力と説明文漏れの検査を標準で有効化 ([`3c2380a`](https://github.com/Ank-red/toolkit-dev/commit/3c2380a))
- 外部から使われていない公開入り口を整理し型定義を自動出力へ統一 ([`3a17edf`](https://github.com/Ank-red/toolkit-dev/commit/3a17edf))

### 🗑️ 削除

- 使われなくなったAI向け文書書き出し機能を廃止 ([`c962ed8`](https://github.com/Ank-red/toolkit-dev/commit/c962ed8))

## [1.5.2] - 2026-12-30

### ✨ 追加

- 設定ファイルの緩和防止・公開境界・機密混入の機械チェックを追加 ([`156a5d0`](https://github.com/Ank-red/toolkit-dev/commit/156a5d0))
- ブラウザ共通の文書変換機能と外部フォント自動除去および設定整列を強化 ([`609c21b`](https://github.com/Ank-red/toolkit-dev/commit/609c21b))

### 🛠️ 変更・改善

- リリース処理と自動公開の実行対象を prime と LTS ブランチに限定し、LTS リリース時の最新指定上書きを防止 ([`73d2bbf`](https://github.com/Ank-red/toolkit-dev/commit/73d2bbf))

### 🐛 修正

- CI ワークフローの ci-release 呼び出し判定で group 名への誤一致を解消 ([`8454b58`](https://github.com/Ank-red/toolkit-dev/commit/8454b58))
- Pure Rust 非公開クレートの license-file 整合検査を修正 ([`63d102a`](https://github.com/Ank-red/toolkit-dev/commit/63d102a))

## [1.5.2-pre.1] - 2026-12-28

### ✨ 追加

- 設定ファイルとスタイル宣言の自動整列および標準スタイル変換設定を追加 ([`26e3af1`](https://github.com/Ank-red/toolkit-dev/commit/26e3af1))

## [1.5.1] - 2026-12-26

### 🛠️ 変更・改善

- 静的解析の既定ルールを強化し複雑な分岐や状態を持たないクラスを検出するよう変更 ([`9d75cc9`](https://github.com/Ank-red/toolkit-dev/commit/9d75cc9))

## [1.5.0] - 2026-12-26

### ✨ 追加

- 一括検証・整形コマンドと宣言的なデータ検証基盤を追加 ([`57e3eb5`](https://github.com/Ank-red/toolkit-dev/commit/57e3eb5))

## [1.4.1-pre.1] - 2026-12-24

### 🐛 修正

- 古いバージョンの更新履歴が抜ける問題とヘルプ内リンク解決を改善 ([`0c41b53`](https://github.com/Ank-red/toolkit-dev/commit/0c41b53))

## [1.4.0] - 2026-12-23

### 🛠️ 変更・改善

- 配布ライセンスを Mozilla Public License 2.0 へ変更 ([`ee22829`](https://github.com/Ank-red/toolkit-dev/commit/ee22829))

### 🐛 修正

- リリース時の対象外変更漏れを防ぎ即時タグ付与と案内文を改善 ([`cf572b5`](https://github.com/Ank-red/toolkit-dev/commit/cf572b5))
- 構成設計書の整形差分と除外対象漏れを解消 ([`300126e`](https://github.com/Ank-red/toolkit-dev/commit/300126e))

## [1.3.0] - 2026-12-20

### ✨ 追加

- 構成仕様書自動生成と共通テスト・セキュリティ・暗号・CSS無害化機能を追加 ([`2485177`](https://github.com/Ank-red/toolkit-dev/commit/2485177))

### 🐛 修正

- 非線形なタグ履歴で変更履歴に同一コミットが重複する不具合を修正 ([`de5e9e4`](https://github.com/Ank-red/toolkit-dev/commit/de5e9e4))

## [1.2.0] - 2026-12-17

### ✨ 追加

- ci-release に Draft/Finalize/Privateガード/deploy_target 解決を追加 (v1.2.0) ([`0287f36`](https://github.com/Ank-red/toolkit-dev/commit/0287f36))

## [1.1.0] - 2026-12-17

### ✨ 追加

- 公開パッケージとビルド成果物の整合検証機能を追加 ([`4cdd346`](https://github.com/Ank-red/toolkit-dev/commit/4cdd346))
- アプリ共通の定数型定義を追加 ([`89cb43a`](https://github.com/Ank-red/toolkit-dev/commit/89cb43a))

## [1.0.2] - 2026-12-17

### 🐛 修正

- リリース再実行時に未完了の公開処理がスキップされる不具合を修正 ([`aaff61f`](https://github.com/Ank-red/toolkit-dev/commit/aaff61f))

## [1.0.1] - 2026-12-17

### ✨ 追加

- 統合リリースとプレリリース公開防止コマンドを追加 ([`974ac70`](https://github.com/Ank-red/toolkit-dev/commit/974ac70))

## [1.0.0] - 2026-12-17

### 🐛 修正

- ライセンス未設定時の誤った既定値表示やバイナリ混入・危険パスの検出漏れを修正 ([`13ef427`](https://github.com/Ank-red/toolkit-dev/commit/13ef427))

### 🗑️ 削除

- 専用の一括更新コマンドを廃止し標準の更新コマンド利用へ統一 ([`1fdc53b`](https://github.com/Ank-red/toolkit-dev/commit/1fdc53b))

## [1.0.0-pre.10] - 2026-12-11

### 🐛 修正

- 更新履歴でバージョンの区切りが消え、前の版の内容が次の版にまとめられる問題を修正 ([`7c68691`](https://github.com/Ank-red/toolkit-dev/commit/7c68691))

## [1.0.0-pre.9] - 2026-12-11

### 🛠️ 変更・改善

- コード一式のまとめ出力の先頭に古い注意書きを入れず、リポジトリ名の見出しにする ([`66b7ecd`](https://github.com/Ank-red/toolkit-dev/commit/66b7ecd))

## [1.0.0-pre.8] - 2026-12-08

### 🐛 修正

- gitオプション注入・context機密/Symlink脱出・update/changelog不具合を根治 ([`15529bf`](https://github.com/Ank-red/toolkit-dev/commit/15529bf))

## [1.0.0-pre.7] - 2026-12-08

### ✨ 追加

- Node互換vite/readme ESM出力・README安全HTML注入・自動プレリリース機構を実装 ([`3822101`](https://github.com/Ank-red/toolkit-dev/commit/3822101))

## [1.0.0-pre.6] - 2026-12-07

### 🐛 修正

- release.yml のタグ取得ガードと空白リリースノート判定を補強 ([`0055ca4`](https://github.com/Ank-red/toolkit-dev/commit/0055ca4))
- release.ts の bun fmt 不正フラグを削除し失敗時ロールバックを実装 ([`a2de573`](https://github.com/Ank-red/toolkit-dev/commit/a2de573))
- package.json の bin に toolkit-dev を追加し検証テストを整備 ([`cd0bf91`](https://github.com/Ank-red/toolkit-dev/commit/cd0bf91))

## [1.0.0-pre.5] - 2026-12-07

### ✨ 追加

- 共通 SemVer ユーティリティと厳格な CLI 引数パーサを追加 ([`41d532c`](https://github.com/Ank-red/toolkit-dev/commit/41d532c))

### 🐛 修正

- release.yml の workflow_dispatch タグ未存在検知と prerelease 上書きを修正 ([`eae1acd`](https://github.com/Ank-red/toolkit-dev/commit/eae1acd))
- ank-update / ank-context / vite ヘルパーの境界値不具合を修正 ([`3a08c2e`](https://github.com/Ank-red/toolkit-dev/commit/3a08c2e))
- ank-release-notes の初回安定版履歴欠落と空出力 0 バイト判定を修正 ([`716863e`](https://github.com/Ank-red/toolkit-dev/commit/716863e))
- ank-release のリリース前厳格ガード・書き換え後検証・CLI/Cargo 処理を修正 ([`6de7b9d`](https://github.com/Ank-red/toolkit-dev/commit/6de7b9d))
- ank-changelog の pendingReleaseTag 対応・Cargo.toml URL 検出・タグ優先順位を修正 ([`7ffb96b`](https://github.com/Ank-red/toolkit-dev/commit/7ffb96b))

## [1.0.0-pre.4] - 2026-12-07

### ✨ 追加

- タグ固定依存を自動追従する ank-update と共通 release.yml を追加 ([`77ea283`](https://github.com/Ank-red/toolkit-dev/commit/77ea283))

## [1.0.0-pre.3] - 2026-12-07

### ✨ 追加

- ank-changelog・Viteメタ注入ヘルパー・安定版範囲解決・機密除外ガードを追加 ([`a7cdd6a`](https://github.com/Ank-red/toolkit-dev/commit/a7cdd6a))

### 🐛 修正

- ank-changelog の出力フォーマットを bun fmt 準拠に調整 ([`1ec5a0f`](https://github.com/Ank-red/toolkit-dev/commit/1ec5a0f))

## [1.0.0-pre.2] - 2026-12-06

### 🐛 修正

- JSON バージョン更新時に既存フォーマットを崩さないようピンポイント置換へ変更 ([`b2e8352`](https://github.com/Ank-red/toolkit-dev/commit/b2e8352))

## [1.0.0-pre.1] - 2026-12-05

### ✨ 追加

- ANKRED 共通開発ツールキット (@ankred/toolkit-dev) の初期実装を追加 ([`c8ec9e9`](https://github.com/Ank-red/toolkit-dev/commit/c8ec9e9))
