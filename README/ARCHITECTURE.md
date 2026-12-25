# ARCHITECTURE — toolkit-dev

> 本ドキュメントは `ank-architecture` により自動生成されます。手動追記は `<!-- manual:start -->` 〜 `<!-- manual:end -->` 内に記載してください。

## 1. 戦区サマリー & レイヤー別モジュール一覧

- 解析対象モジュール数: **29**
- 総行数: **10,723** 行
- 800 行超ファイル数: **0**
- doc 未記載の公開要素数: **0**

| レイヤー | ファイル                    | 行数 | 要約                                                                                                                       |
| :------- | :-------------------------- | ---: | :------------------------------------------------------------------------------------------------------------------------- |
| `root`   | `cli.ts`                    |   85 | ANKRED 共通開発ツールキット統合 CLI ルーター (`ank-dev`)                                                                   |
| `root`   | `index.ts`                  |  202 | —                                                                                                                          |
| `src`    | `src/architecture.ts`       |  732 | リポジトリ構成・公開 API 仕様書自動生成 CLI (`ank-architecture` / `ank-dev architecture`)                                  |
| `src`    | `src/architectureFormat.ts` |  183 | `ank-architecture` 向けの Markdown 整形・エスケープ・Mermaid 生成ヘルパー                                                  |
| `src`    | `src/buildExports.ts`       |  553 | Node.js / Bun 互換 ESM サブパス出力ビルダー (`dist/vite.js`, `dist/readme.js` + `.d.ts`)                                   |
| `src`    | `src/changelog.ts`          |  333 | ANKRED 共通バージョン履歴・CHANGELOG 生成ツール (`ank-changelog`)                                                          |
| `src`    | `src/ciRelease.ts`          |  711 | ANKRED 共通 CI リリース・外部レジストリ公開エンジン (`ank-ci-release` / `ank-dev ci-release`)                              |
| `src`    | `src/ciReleaseGithub.ts`    |  456 | CI リリース向け GitHub API / GitHub Release 操作ヘルパー                                                                   |
| `src`    | `src/ciReleaseRegistry.ts`  |  299 | CI リリース向け外部レジストリ（npm / crates.io）検証・公開ハンドラ                                                         |
| `src`    | `src/cliArgs.ts`            |  200 | 全 CLI ツール共通の厳格な引数パーサ                                                                                        |
| `src`    | `src/commitHistory.ts`      |  502 | コミット履歴の分類とタグ単位の範囲収集（`changelog.ts` / `vite.ts` 共通のコア層）                                          |
| `src`    | `src/config.ts`             |  141 | —                                                                                                                          |
| `src`    | `src/context.ts`            |  511 | ANKRED 共通 AI コンテキスト用 Markdown 集約ツール (`ank-context`)                                                          |
| `src`    | `src/crypto.ts`             |  328 | Web Crypto / 標準 API ベース暗号・エンコードヘルパー (`@ankred/toolkit-dev/crypto`)                                        |
| `src`    | `src/fileSnapshot.ts`       |  112 | 途中失敗時のロールバック用ファイルスナップショット取得・復元モジュール                                                     |
| `src`    | `src/packageVerify.ts`      |  388 | パッケージ公開物・`dist/` 同期・`package.json` 整合検証ヘルパー (`@ankred/toolkit-dev/packageVerify`)                      |
| `src`    | `src/processRunner.ts`      |  103 | 外部プロセス実行・レジストリ HTTP 照会の共通ラッパ                                                                         |
| `src`    | `src/readme.ts`             |  546 | ルート `README.md` の安全 HTML 変換・目次抽出ヘルパー (`@ankred/toolkit-dev/readme`)                                       |
| `src`    | `src/readmeInline.ts`       |  669 | README 安全変換のインライン解析・URL サニタイズ・見出しID生成ヘルパー                                                      |
| `src`    | `src/release.ts`            |  625 | ANKRED 共通 SemVer リリース自動化ツール (`ank-release`)                                                                    |
| `src`    | `src/releaseGit.ts`         |  307 | `ank-release` 向けの Git 検査・タグ検証・原子的 push・完了メッセージ組み立てヘルパー                                       |
| `src`    | `src/releaseNotes.ts`       |  334 | ANKRED 共通リリースノート生成ツール (`ank-release-notes`)                                                                  |
| `src`    | `src/sanitizeCss.ts`        |  178 | カスタム CSS サニタイザ (`@ankred/toolkit-dev/sanitizeCss`)                                                                |
| `src`    | `src/security.ts`           |  394 | 共通セキュリティ検証ヘルパー (`@ankred/toolkit-dev/security`)                                                              |
| `src`    | `src/semver.ts`             |  281 | SemVer パース・比較・プレリリース識別子検証・安全な Git 参照／パス検証ユーティリティ                                       |
| `src`    | `src/svelteExports.ts`      |  523 | Svelte 5 / TypeScript ライブラリ向け共通 `dist/` パッケージビルダー (`@ankred/toolkit-dev/svelteExports`)                  |
| `src`    | `src/testing.ts`            |  218 | 共通ユニットテスト支援ヘルパー (`@ankred/toolkit-dev/testing`)                                                             |
| `src`    | `src/versionFiles.ts`       |  420 | バージョン管理ファイル（`package.json` / `src-tauri/tauri.conf.json` / `Cargo.toml` / `Cargo.lock`）の検出・整合検証・置換 |
| `src`    | `src/vite.ts`               |  389 | Vite 向けアプリメタ情報・変更履歴・README 安全注入ヘルパー (`@ankred/toolkit-dev/vite`)                                    |

## 2. モジュール依存関係図

ローカル import 解析に基づくモジュール依存グラフです。

```mermaid
flowchart LR
  n_cli_ts["cli.ts"]
  n_index_ts["index.ts"]
  n_src_architecture_ts["src/architecture.ts"]
  n_src_architectureFormat_ts["src/architectureFormat.ts"]
  n_src_buildExports_ts["src/buildExports.ts"]
  n_src_changelog_ts["src/changelog.ts"]
  n_src_ciRelease_ts["src/ciRelease.ts"]
  n_src_ciReleaseGithub_ts["src/ciReleaseGithub.ts"]
  n_src_ciReleaseRegistry_ts["src/ciReleaseRegistry.ts"]
  n_src_cliArgs_ts["src/cliArgs.ts"]
  n_src_commitHistory_ts["src/commitHistory.ts"]
  n_src_config_ts["src/config.ts"]
  n_src_context_ts["src/context.ts"]
  n_src_crypto_ts["src/crypto.ts"]
  n_src_fileSnapshot_ts["src/fileSnapshot.ts"]
  n_src_packageVerify_ts["src/packageVerify.ts"]
  n_src_processRunner_ts["src/processRunner.ts"]
  n_src_readme_ts["src/readme.ts"]
  n_src_readmeInline_ts["src/readmeInline.ts"]
  n_src_release_ts["src/release.ts"]
  n_src_releaseGit_ts["src/releaseGit.ts"]
  n_src_releaseNotes_ts["src/releaseNotes.ts"]
  n_src_sanitizeCss_ts["src/sanitizeCss.ts"]
  n_src_security_ts["src/security.ts"]
  n_src_semver_ts["src/semver.ts"]
  n_src_svelteExports_ts["src/svelteExports.ts"]
  n_src_testing_ts["src/testing.ts"]
  n_src_versionFiles_ts["src/versionFiles.ts"]
  n_src_vite_ts["src/vite.ts"]
  n_cli_ts --> n_src_architecture_ts
  n_cli_ts --> n_src_changelog_ts
  n_cli_ts --> n_src_ciRelease_ts
  n_cli_ts --> n_src_context_ts
  n_cli_ts --> n_src_releaseNotes_ts
  n_cli_ts --> n_src_release_ts
  n_index_ts --> n_src_architecture_ts
  n_index_ts --> n_src_changelog_ts
  n_index_ts --> n_src_ciRelease_ts
  n_index_ts --> n_src_cliArgs_ts
  n_index_ts --> n_src_config_ts
  n_index_ts --> n_src_context_ts
  n_index_ts --> n_src_crypto_ts
  n_index_ts --> n_src_packageVerify_ts
  n_index_ts --> n_src_readme_ts
  n_index_ts --> n_src_releaseNotes_ts
  n_index_ts --> n_src_release_ts
  n_index_ts --> n_src_sanitizeCss_ts
  n_index_ts --> n_src_security_ts
  n_index_ts --> n_src_semver_ts
  n_index_ts --> n_src_svelteExports_ts
  n_index_ts --> n_src_testing_ts
  n_index_ts --> n_src_vite_ts
  n_src_architecture_ts --> n_src_architectureFormat_ts
  n_src_architecture_ts --> n_src_cliArgs_ts
  n_src_changelog_ts --> n_src_cliArgs_ts
  n_src_changelog_ts --> n_src_commitHistory_ts
  n_src_changelog_ts --> n_src_config_ts
  n_src_changelog_ts --> n_src_semver_ts
  n_src_ciReleaseGithub_ts --> n_src_processRunner_ts
  n_src_ciReleaseRegistry_ts --> n_src_processRunner_ts
  n_src_ciReleaseRegistry_ts --> n_src_semver_ts
  n_src_ciReleaseRegistry_ts --> n_src_versionFiles_ts
  n_src_ciRelease_ts --> n_src_ciReleaseGithub_ts
  n_src_ciRelease_ts --> n_src_ciReleaseRegistry_ts
  n_src_ciRelease_ts --> n_src_cliArgs_ts
  n_src_ciRelease_ts --> n_src_processRunner_ts
  n_src_ciRelease_ts --> n_src_releaseNotes_ts
  n_src_ciRelease_ts --> n_src_semver_ts
  n_src_ciRelease_ts --> n_src_versionFiles_ts
  n_src_commitHistory_ts --> n_src_semver_ts
  n_src_context_ts --> n_src_cliArgs_ts
  n_src_context_ts --> n_src_config_ts
  n_src_context_ts --> n_src_semver_ts
  n_src_readme_ts --> n_src_readmeInline_ts
  n_src_releaseNotes_ts --> n_src_changelog_ts
  n_src_releaseNotes_ts --> n_src_cliArgs_ts
  n_src_releaseNotes_ts --> n_src_config_ts
  n_src_releaseNotes_ts --> n_src_semver_ts
  n_src_release_ts --> n_src_changelog_ts
  n_src_release_ts --> n_src_cliArgs_ts
  n_src_release_ts --> n_src_config_ts
  n_src_release_ts --> n_src_fileSnapshot_ts
  n_src_release_ts --> n_src_releaseGit_ts
  n_src_release_ts --> n_src_semver_ts
  n_src_release_ts --> n_src_versionFiles_ts
  n_src_versionFiles_ts --> n_src_config_ts
  n_src_vite_ts --> n_src_commitHistory_ts
  n_src_vite_ts --> n_src_readme_ts
```

## 3. 公開型・Discriminated Union・Rust 型カタログ

| 種別        | 型名                            | ファイル                    | 説明                                                                        |
| :---------- | :------------------------------ | :-------------------------- | :-------------------------------------------------------------------------- |
| `interface` | `PublicTypeEntry`               | `src/architecture.ts`       | 公開型カタログの 1 項目                                                     |
| `interface` | `PublicFunctionEntry`           | `src/architecture.ts`       | 公開関数・Tauri コマンドの 1 項目                                           |
| `interface` | `ScannedModule`                 | `src/architecture.ts`       | 解析済みモジュール情報                                                      |
| `interface` | `ArchitectureMetrics`           | `src/architecture.ts`       | 品質メトリクス集計結果                                                      |
| `interface` | `GenerateArchitectureOptions`   | `src/architecture.ts`       | `generateArchitectureMarkdown` のオプション                                 |
| `interface` | `GenerateArchitectureResult`    | `src/architecture.ts`       | `generateArchitectureMarkdown` の実行結果                                   |
| `interface` | `MermaidModuleNode`             | `src/architectureFormat.ts` | Mermaid 図構築に必要なモジュール情報の最小構造                              |
| `interface` | `BuildExportsOptions`           | `src/buildExports.ts`       | `buildNodeCompatibleExports` の実行オプション                               |
| `interface` | `ReadmeTocItem`                 | `src/buildExports.ts`       | 生成後に `bun fmt` で整形するか（既定: `true`）                             |
| `interface` | `RenderedReadmeResult`          | `src/buildExports.ts`       | Markdown 変換結果                                                           |
| `interface` | `RenderReadmeOptions`           | `src/buildExports.ts`       | `renderSafeReadmeMarkdown` のオプション                                     |
| `interface` | `LoadAppReadmeOptions`          | `src/buildExports.ts`       | `loadAndRenderAppReadme` のオプション                                       |
| `interface` | `SanitizeReadmeUrlOptions`      | `src/buildExports.ts`       | `sanitizeReadmeUrl` のオプション                                            |
| `interface` | `AppMeta`                       | `src/buildExports.ts`       | 指定ディレクトリ配下の `README.md` を安全に読み込み、HTML と TOC へ変換する |
| `interface` | `CreateAppDefinesOptions`       | `src/buildExports.ts`       | `createAppDefines` の入力オプション                                         |
| `interface` | `ReadmeAssetsPluginOptions`     | `src/buildExports.ts`       | `readmeAssetsPlugin` の設定オプション                                       |
| `interface` | `ViteCompatiblePlugin`          | `src/buildExports.ts`       | Vite プラグインとの構造的互換型（`vite` へのランタイム依存を回避）          |
| `interface` | `Pbkdf2DeriveOptions`           | `src/buildExports.ts`       | PBKDF2 鍵導出オプション                                                     |
| `interface` | `AesGcmEncryptedPayload`        | `src/buildExports.ts`       | AES-256-GCM 暗号化結果ペイロード（Base64URL エンコード文字列）              |
| `interface` | `AesGcmOptions`                 | `src/buildExports.ts`       | AES-256-GCM 暗号化・復号オプション                                          |
| `interface` | `SanitizeCssOptions`            | `src/buildExports.ts`       | `sanitizeCustomCss` のオプション                                            |
| `interface` | `SanitizeCssReport`             | `src/buildExports.ts`       | `inspectCustomCss` の診断結果                                               |
| `interface` | `FormatChangelogOptions`        | `src/changelog.ts`          | Markdown フォーマットオプション                                             |
| `interface` | `GenerateChangelogFileOptions`  | `src/changelog.ts`          | CHANGELOG ファイル生成オプション                                            |
| `interface` | `GenerateChangelogFileResult`   | `src/changelog.ts`          | CHANGELOG ファイル生成結果                                                  |
| `type`      | `PrereleaseMode`                | `src/ciRelease.ts`          | プレリリース判定モード                                                      |
| `type`      | `DeployTargetMode`              | `src/ciRelease.ts`          | デプロイ先指定モード                                                        |
| `type`      | `ResolvedDeployTarget`          | `src/ciRelease.ts`          | 解決済みデプロイ先                                                          |
| `interface` | `CiReleaseOptions`              | `src/ciRelease.ts`          | `runCiRelease` オプション                                                   |
| `interface` | `CiReleaseResult`               | `src/ciRelease.ts`          | `runCiRelease` 実行結果                                                     |
| `interface` | `GithubActionContext`           | `src/ciReleaseGithub.ts`    | GitHub 操作共通パラメータ                                                   |
| `interface` | `ReleasePublishParams`          | `src/ciReleaseGithub.ts`    | GitHub Release 作成・更新パラメータ                                         |
| `interface` | `FixUpdaterJsonParams`          | `src/ciReleaseGithub.ts`    | `latest.json` URL 書き換えパラメータ                                        |
| `interface` | `FinalizeReleaseParams`         | `src/ciReleaseGithub.ts`    | Draft Release 公開（finalize）パラメータ                                    |
| `interface` | `RegistryPublishContext`        | `src/ciReleaseRegistry.ts`  | 公開ハンドラの入力コンテキスト                                              |
| `interface` | `RegistryPublishOutcome`        | `src/ciReleaseRegistry.ts`  | 単一レジストリの公開実行結果                                                |
| `interface` | `RegistryPublisher`             | `src/ciReleaseRegistry.ts`  | レジストリ公開戦略インターフェース                                          |
| `interface` | `CliArgSpec`                    | `src/cliArgs.ts`            | CLI 引数パーサの仕様定義                                                    |
| `interface` | `ParsedCliArgs`                 | `src/cliArgs.ts`            | パース済み CLI 引数                                                         |
| `type`      | `ChangelogCategory`             | `src/commitHistory.ts`      | コミット変更履歴の分類カテゴリ                                              |
| `interface` | `ClassifiedCommit`              | `src/commitHistory.ts`      | 分類済みコミット情報                                                        |
| `interface` | `RangeCommit`                   | `src/commitHistory.ts`      | 範囲収集で得た 1 コミット                                                   |
| `interface` | `TagRange`                      | `src/commitHistory.ts`      | タグ 1 つ分（または未タグの HEAD 側）のコミット範囲                         |
| `type`      | `GitRunner`                     | `src/commitHistory.ts`      | Git 実行関数（成功時は標準出力、失敗時は `null`）                           |
| `interface` | `ChangelogCommitEntry`          | `src/commitHistory.ts`      | 1 コミット分の変更履歴レコード                                              |
| `interface` | `ChangelogRelease`              | `src/commitHistory.ts`      | タグ単位でまとめた変更履歴リリース                                          |
| `interface` | `FlatCommitEntry`               | `src/commitHistory.ts`      | フラット配列形式のコミットエントリ                                          |
| `interface` | `CollectGitChangelogOptions`    | `src/commitHistory.ts`      | Git 履歴収集オプション                                                      |
| `interface` | `ReleaseConfig`                 | `src/config.ts`             | リリース自動化 (`ank-release`) 向け設定                                     |
| `interface` | `ContextConfig`                 | `src/config.ts`             | AI コンテキスト出力 (`ank-context`) 向け設定                                |
| `interface` | `ReleaseNotesConfig`            | `src/config.ts`             | リリースノート生成 (`ank-release-notes`) 向け設定                           |
| `interface` | `ChangelogConfig`               | `src/config.ts`             | バージョン履歴生成 (`ank-changelog`) 向け設定                               |
| `interface` | `ToolkitDevConfig`              | `src/config.ts`             | `@ankred/toolkit-dev` のプロジェクト設定                                    |
| `interface` | `GenerateContextOptions`        | `src/context.ts`            | コンテキスト生成オプション                                                  |
| `interface` | `GenerateContextResult`         | `src/context.ts`            | コンテキスト生成結果                                                        |
| `interface` | `Pbkdf2DeriveOptions`           | `src/crypto.ts`             | PBKDF2 鍵導出オプション                                                     |
| `interface` | `AesGcmEncryptedPayload`        | `src/crypto.ts`             | AES-256-GCM 暗号化結果ペイロード（Base64URL エンコード文字列）              |
| `interface` | `AesGcmOptions`                 | `src/crypto.ts`             | AES-256-GCM 暗号化・復号オプション                                          |
| `interface` | `FileSnapshot`                  | `src/fileSnapshot.ts`       | ロールバック用の単一ファイルスナップショット                                |
| `interface` | `VerifyDistExportsSyncOptions`  | `src/packageVerify.ts`      | `verifyDistExportsSync` の入力オプション                                    |
| `interface` | `VerifyDistExportsSyncResult`   | `src/packageVerify.ts`      | `verifyDistExportsSync` の検証結果                                          |
| `interface` | `VerifyPackageJsonFilesOptions` | `src/packageVerify.ts`      | `verifyPackageJsonFiles` の入力オプション                                   |
| `interface` | `VerifyPackageJsonFilesResult`  | `src/packageVerify.ts`      | `verifyPackageJsonFiles` の検証結果                                         |
| `interface` | `CommandResult`                 | `src/processRunner.ts`      | 外部コマンド実行結果                                                        |
| `interface` | `CommandRunOptions`             | `src/processRunner.ts`      | 外部コマンド実行オプション                                                  |
| `type`      | `CommandRunner`                 | `src/processRunner.ts`      | 外部コマンド実行インターフェース（テスト DI 用）                            |
| `interface` | `RegistryHttpResponse`          | `src/processRunner.ts`      | 外部レジストリ HTTP 応答の最小インターフェース                              |
| `type`      | `RegistryFetcher`               | `src/processRunner.ts`      | 外部レジストリ照会インターフェース（テスト DI 用）                          |
| `interface` | `ReadmeTocItem`                 | `src/readmeInline.ts`       | 抽出された見出し目次項目                                                    |
| `interface` | `RenderedReadmeResult`          | `src/readmeInline.ts`       | Markdown 変換結果                                                           |
| `interface` | `RenderReadmeOptions`           | `src/readmeInline.ts`       | `renderSafeReadmeMarkdown` のオプション                                     |
| `interface` | `LoadAppReadmeOptions`          | `src/readmeInline.ts`       | `loadAndRenderAppReadme` のオプション                                       |
| `interface` | `SanitizeReadmeUrlOptions`      | `src/readmeInline.ts`       | `sanitizeReadmeUrl` のオプション                                            |
| `interface` | `ReleaseOptions`                | `src/release.ts`            | リリース実行オプション                                                      |
| `interface` | `PreflightStep`                 | `src/release.ts`            | 事前検証ステップ定義                                                        |
| `interface` | `PostBumpStep`                  | `src/release.ts`            | バージョン更新後の整形・検証ステップ定義                                    |
| `interface` | `ReleaseCmdOptions`             | `src/releaseGit.ts`         | 外部コマンド実行オプション                                                  |
| `interface` | `BumpCompletionParams`          | `src/releaseGit.ts`         | バージョン更新完了案内メッセージ生成パラメータ                              |
| `interface` | `ReleaseCommit`                 | `src/releaseNotes.ts`       | コミットの 1 行情報                                                         |
| `interface` | `FormatReleaseNotesOptions`     | `src/releaseNotes.ts`       | リリースノート生成オプション                                                |
| `interface` | `SanitizeCssOptions`            | `src/sanitizeCss.ts`        | `sanitizeCustomCss` のオプション                                            |
| `interface` | `SanitizeCssReport`             | `src/sanitizeCss.ts`        | `inspectCustomCss` の診断結果                                               |
| `interface` | `ParsedVersion`                 | `src/semver.ts`             | パース済み SemVer 構造                                                      |
| `type`      | `BumpCommand`                   | `src/semver.ts`             | サポートするリリースサブコマンド                                            |
| `interface` | `SvelteCompilerLike`            | `src/svelteExports.ts`      | 注入された `svelte/compiler` 互換インタフェース                             |
| `interface` | `SvelteComponentExportSpec`     | `src/svelteExports.ts`      | 公開 Svelte コンポーネントの型定義生成仕様                                  |
| `interface` | `SvelteLibraryExportsConfig`    | `src/svelteExports.ts`      | `buildSvelteLibraryExports` の構成設定                                      |
| `interface` | `BuildSvelteExportsOptions`     | `src/svelteExports.ts`      | `buildSvelteLibraryExports` の実行オプション                                |
| `interface` | `TempDirTracker`                | `src/testing.ts`            | 一時ディレクトリ追跡・自動清掃ヘルパー                                      |
| `type`      | `FetchMockHandler`              | `src/testing.ts`            | `mockFetchSequence` の各ステップハンドラ型                                  |
| `interface` | `RecordedFetchCall`             | `src/testing.ts`            | 記録された `fetch` 呼び出し情報                                             |
| `interface` | `MockFetchController`           | `src/testing.ts`            | `mockFetchSequence` の戻り値ハンドル                                        |
| `interface` | `DetectedVersionTargets`        | `src/versionFiles.ts`       | プロジェクト内で検出されたバージョン管理対象ファイル                        |
| `interface` | `AppMeta`                       | `src/vite.ts`               | 正規化済みアプリメタ情報                                                    |
| `interface` | `CreateAppDefinesOptions`       | `src/vite.ts`               | `createAppDefines` の入力オプション                                         |
| `interface` | `ReadmeAssetsPluginOptions`     | `src/vite.ts`               | `readmeAssetsPlugin` の設定オプション                                       |
| `interface` | `ViteCompatiblePlugin`          | `src/vite.ts`               | Vite プラグインとの構造的互換型（`vite` へのランタイム依存を回避）          |

## 4. 公開関数・Tauri コマンド仕様一覧

| 種別       | シグネチャ                                                                                                                                                       | ファイル                    | 説明                                                                                                                         |
| :--------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `function` | `export function generateArchitectureMarkdown( options: GenerateArchitectureOptions =`                                                                           | `src/architecture.ts`       | 指定リポジトリを走査し、`README/ARCHITECTURE.md` の内容を生成・出力・検証する                                                |
| `function` | `export function runArchitectureCli(argv: string[]): void`                                                                                                       | `src/architecture.ts`       | `ank-architecture` / `ank-dev architecture` CLI エントリポイント                                                             |
| `function` | `export function cleanDocLine(raw: string): string`                                                                                                              | `src/architectureFormat.ts` | doc コメントの 1 行を Markdown テーブル掲載向けに正規化する                                                                  |
| `function` | `export function sanitizeMermaidId(raw: string): string`                                                                                                         | `src/architectureFormat.ts` | 任意の文字列を Mermaid ノード ID として安全な識別子へ変換する                                                                |
| `function` | `export function escapeMarkdownCell(text: string): string`                                                                                                       | `src/architectureFormat.ts` | Markdown テーブルセル内に安全に埋め込めるよう `\|` と改行をエスケープする                                                    |
| `function` | `export function buildMermaidGraph( modules: readonly MermaidModuleNode[], maxMermaidNodes: number, ): string`                                                   | `src/architectureFormat.ts` | モジュール一覧から Mermaid `flowchart LR` ブロックを生成する                                                                 |
| `function` | `export function extractManualBlock(existingContent: string): string \| null`                                                                                    | `src/architectureFormat.ts` | 既存の Markdown 本文から手動記述保護ブロック（`manual:start` 〜 `manual:end`）を抽出する                                     |
| `function` | `export function formatMarkdownWithBunFmt( rawMarkdown: string, outputFile: string, rootDir: string, ): string`                                                  | `src/architectureFormat.ts` | `bun fmt --no-script --stdin-filepath` を用いて Markdown 全文を整形し、LF 正規化済み文字列を返す                             |
| `function` | `export async function buildNodeCompatibleExports( rootDir: string = path.resolve(import.meta.dir, ".."), options: BuildExportsOptions =`                        | `src/buildExports.ts`       | `src/vite.ts` と `src/readme.ts` から Node/Bun 互換の ESM `.js` + `.d.ts` を生成する                                         |
| `function` | `export function formatChangelogMarkdown( releases: readonly ChangelogRelease[], options: FormatChangelogOptions =`                                              | `src/changelog.ts`          | リリース履歴配列を `README/CHANGELOG.md` 形式の Markdown へ整形する                                                          |
| `function` | `export function parseRepoUrlFromCargoToml( cargoTomlContent: string, ): string \| undefined`                                                                    | `src/changelog.ts`          | `Cargo.toml` テキストの `[package]` セクション内 `repository` から正規化済みリポジトリ URL を抽出する                        |
| `function` | `export function detectRepoUrlFromCargoToml(cwd: string): string \| undefined`                                                                                   | `src/changelog.ts`          | 指定ディレクトリの `Cargo.toml`（Pure Rust クレート等）からリポジトリ URL を検出する                                         |
| `function` | `export function generateChangelogFile( options: GenerateChangelogFileOptions, ): GenerateChangelogFileResult`                                                   | `src/changelog.ts`          | Git 履歴から `README/CHANGELOG.md` ファイルを生成・書き出す                                                                  |
| `function` | `export function runChangelogCli(argv: string[]): void`                                                                                                          | `src/changelog.ts`          | CLI 引数をパースして CHANGELOG 生成または JSON 出力を実行する                                                                |
| `function` | `export async function isNpmVersionPublished( packageName: string, version: string, fetchRegistry: RegistryFetcher = defaultFetchRegistry, ): Promise<boolean>`  | `src/ciRelease.ts`          | npm レジストリに指定パッケージの指定バージョンが公開済みかを照会する                                                         |
| `function` | `export async function isCratesVersionPublished( crateName: string, version: string, fetchRegistry: RegistryFetcher = defaultFetchRegistry, ): Promise<boolean>` | `src/ciRelease.ts`          | crates.io レジストリに指定クレートの指定バージョンが公開済みかを照会する                                                     |
| `function` | `export async function runCiRelease( options: CiReleaseOptions =`                                                                                                | `src/ciRelease.ts`          | 統合 CI リリース処理（タグ作成・GitHub Release 更新・npm / crates.io 公開判定および実行）                                    |
| `function` | `export function runAssertStableCli(argv: string[]): void`                                                                                                       | `src/ciRelease.ts`          | `ank-dev assert-stable` CLI エントリポイント                                                                                 |
| `function` | `export async function runCiReleaseCli(argv: string[]): Promise<void>`                                                                                           | `src/ciRelease.ts`          | `ank-dev ci-release` / `ank-ci-release` CLI エントリポイント                                                                 |
| `function` | `export function writeGithubOutputs( outputPath: string \| undefined, entries: Record<string, string \| boolean>, ): void`                                       | `src/ciReleaseGithub.ts`    | GitHub Actions の `GITHUB_OUTPUT` 形式で行を追記する                                                                         |
| `function` | `export function assertValidReleaseId(raw: string \| undefined): string`                                                                                         | `src/ciReleaseGithub.ts`    | Release ID / Asset ID が安全な数値文字列であることを検証する                                                                 |
| `function` | `export function resolveGithubRepository( env: Record<string, string \| undefined>, ): string`                                                                   | `src/ciReleaseGithub.ts`    | `GITHUB_REPOSITORY` 環境変数から `owner/repo` を検証して返す                                                                 |
| `function` | `export function assertPrivateRepository(ctx: GithubActionContext): void`                                                                                        | `src/ciReleaseGithub.ts`    | リポジトリが Private であることを Fail-Closed で検証する                                                                     |
| `function` | `export function formatReleaseTitle( tagName: string, titlePrefix: string \| undefined, ): string`                                                               | `src/ciReleaseGithub.ts`    | リリースタイトルを接頭辞付きで整形する                                                                                       |
| `function` | `export function fixUpdaterLatestJson(params: FixUpdaterJsonParams): void`                                                                                       | `src/ciReleaseGithub.ts`    | Draft Release に添付された `latest.json` のダウンロード URL を該当タグ配下へ書き換える                                       |
| `function` | `export function createOrUpdateDraftRelease(params: ReleasePublishParams):`                                                                                      | `src/ciReleaseGithub.ts`    | 単一 Draft Release を作成または更新して `release_id` を返す                                                                  |
| `function` | `export function finalizeDraftRelease(params: FinalizeReleaseParams): boolean`                                                                                   | `src/ciReleaseGithub.ts`    | Draft Release をアトミックに公開する                                                                                         |
| `function` | `export function createOrEditRelease(params: ReleasePublishParams): boolean`                                                                                     | `src/ciReleaseGithub.ts`    | 通常の GitHub Release を作成または更新する                                                                                   |
| `function` | `export function assertStableVersion(version: string): string`                                                                                                   | `src/ciReleaseRegistry.ts`  | バージョン文字列が安定版（プレリリース識別子を含まない `MAJOR.MINOR.PATCH`）であることを検証する                             |
| `function` | `export async function isNpmVersionPublished( packageName: string, version: string, fetchRegistry: RegistryFetcher, ): Promise<boolean>`                         | `src/ciReleaseRegistry.ts`  | npm レジストリに指定パッケージの指定バージョンが公開済みかを照会する                                                         |
| `function` | `export async function isCratesVersionPublished( crateName: string, version: string, fetchRegistry: RegistryFetcher, ): Promise<boolean>`                        | `src/ciReleaseRegistry.ts`  | crates.io レジストリに指定クレートの指定バージョンが公開済みかを照会する                                                     |
| `function` | `export async function executePublishCratesOnly( ctx: RegistryPublishContext, ): Promise<`                                                                       | `src/ciReleaseRegistry.ts`  | crates.io 専用公開ステップ（OIDC トークン発行直後の呼び出し用）を実行する                                                    |
| `function` | `export function hasHelpFlag( argv: readonly string[], spec?: CliArgSpec, ): boolean`                                                                            | `src/cliArgs.ts`            | `--` より前に `--help` / `-h` フラグが含まれているかを安全に判定する                                                         |
| `function` | `export function parseCliArgs( argv: readonly string[], spec: CliArgSpec, ): ParsedCliArgs`                                                                      | `src/cliArgs.ts`            | CLI 引数配列を厳格にパースする                                                                                               |
| `function` | `export function parseNonNegativeNumberOption( raw: string \| undefined, flagName: string, ): number \| undefined`                                               | `src/cliArgs.ts`            | 0 以上の数値オプション文字列を厳格にパースする（`0` を有効値として扱う）                                                     |
| `function` | `export function parseNonNegativeIntegerOption( raw: string \| undefined, flagName: string, ): number \| undefined`                                              | `src/cliArgs.ts`            | 0 以上の整数オプション文字列を厳格にパースする（`0` を有効値として扱い、小数・負数・非数値は拒否する）                       |
| `function` | `export function classifyCommitSubject( subject: string, ): ClassifiedCommit \| null`                                                                            | `src/commitHistory.ts`      | コミット 1 行目サブジェクトを ANKRED 5 種規約で分類する（非掲載対象なら `null`）                                             |
| `function` | `export function compareTagSafely(a: string, b: string): number`                                                                                                 | `src/commitHistory.ts`      | SemVer として比較し、比較できない場合は安定版優先・文字列順で比較する                                                        |
| `function` | `export function normalizeSemverTagName( tagName: string, includePrereleaseTags: boolean, ): string \| null`                                                     | `src/commitHistory.ts`      | タグ名（`v1.2.3` / `app-v1.2.3` / `1.2.3`）を `v` 付きバージョンへ正規化する（対象外は `null`）                              |
| `function` | `export function extractSemverTag( refs: string, includePrereleaseTags: boolean, ): string \| null`                                                              | `src/commitHistory.ts`      | `git log --format=%D` のデコレーション文字列から最も高い SemVer タグを抽出する                                               |
| `function` | `export function collectCommitsByTag( runGit: GitRunner, options:`                                                                                               | `src/commitHistory.ts`      | HEAD から到達できる SemVer タグごとに「直前のタグ..タグ」の範囲でコミットを収集する                                          |
| `function` | `export function collectGitChangelog( options: CollectGitChangelogOptions =`                                                                                     | `src/commitHistory.ts`      | Git ログからタグ単位でグルーピングされた変更履歴配列を構築する（Node.js / Bun 両対応）                                       |
| `function` | `export function toFlatChangelogEntries( releases: readonly ChangelogRelease[], ): FlatCommitEntry[]`                                                            | `src/commitHistory.ts`      | タグ単位のリリース履歴配列をフラットなコミット配列へ変換する                                                                 |
| `function` | `export function loadToolkitDevConfig(cwd: string): ToolkitDevConfig`                                                                                            | `src/config.ts`             | 指定ディレクトリから `toolkit-dev.config.json` または `package.json#toolkitDev` を読み込む                                   |
| `function` | `export function buildMarkdownFence(content: string): string`                                                                                                    | `src/context.ts`            | 本文内の最長連続バッククォート数 + 1（最低 3）の安全なコードフェンス文字列を生成する                                         |
| `function` | `export function isForbiddenSecretPath(filePath: string): boolean`                                                                                               | `src/context.ts`            | 機密ファイル（`.env` / `.dev.vars` / 秘密鍵 / 機密ディレクトリ等）に該当するか判定する                                       |
| `function` | `export function filterTargetFiles( filePaths: readonly string[], options:`                                                                                      | `src/context.ts`            | Git 管理下および未追跡（`.gitignore` 除外済み）のファイル一覧から対象パスを絞り込む                                          |
| `function` | `export async function generateContextMarkdown( options: GenerateContextOptions, ): Promise<GenerateContextResult>`                                              | `src/context.ts`            | リポジトリ内の対象ファイルを 1 つの Markdown ファイルへ結合して出力する                                                      |
| `function` | `export async function runContextCli(argv: string[]): Promise<void>`                                                                                             | `src/context.ts`            | CLI 引数をパースして `generateContextMarkdown` を実行する                                                                    |
| `function` | `export function bytesToBase64(bytes: Uint8Array): string`                                                                                                       | `src/crypto.ts`             | バイト列を標準 Base64 文字列へエンコードする                                                                                 |
| `function` | `export function base64ToBytes(base64: string): Uint8Array`                                                                                                      | `src/crypto.ts`             | 標準 Base64 文字列をバイト列へデコードする                                                                                   |
| `function` | `export function bytesToBase64Url(bytes: Uint8Array): string`                                                                                                    | `src/crypto.ts`             | バイト列を Base64URL（パディングなし）文字列へエンコードする                                                                 |
| `function` | `export function base64UrlToBytes(base64Url: string): Uint8Array`                                                                                                | `src/crypto.ts`             | Base64URL 文字列をバイト列へデコードする                                                                                     |
| `function` | `export function constantTimeEqual( a: string \| Uint8Array, b: string \| Uint8Array, ): boolean`                                                                | `src/crypto.ts`             | 2 つの文字列またはバイト列を定数時間（タイミング攻撃耐性）で比較する                                                         |
| `function` | `export async function derivePbkdf2Key( password: string, salt: Uint8Array, options: Pbkdf2DeriveOptions =`                                                      | `src/crypto.ts`             | PBKDF2-HMAC-SHA-256 を用いてパスワードとソルトから AES-GCM 用の `CryptoKey` を導出する                                       |
| `function` | `export async function derivePbkdf2Bytes( password: string, salt: Uint8Array, options: Pbkdf2DeriveOptions =`                                                    | `src/crypto.ts`             | PBKDF2-HMAC-SHA-256 を用いてパスワードから生のバイト列を導出する                                                             |
| `function` | `export async function encryptAesGcm( plaintext: string \| Uint8Array, keyOrPassword: CryptoKey \| string, options: AesGcmOptions =`                             | `src/crypto.ts`             | AES-256-GCM で文字列またはバイト列を暗号化する                                                                               |
| `function` | `export async function decryptAesGcmBytes( payload: AesGcmEncryptedPayload, keyOrPassword: CryptoKey \| string, options: AesGcmOptions =`                        | `src/crypto.ts`             | AES-256-GCM ペイロードを復号してバイト列を返す                                                                               |
| `function` | `export async function decryptAesGcmText( payload: AesGcmEncryptedPayload, keyOrPassword: CryptoKey \| string, options: AesGcmOptions =`                         | `src/crypto.ts`             | AES-256-GCM ペイロードを復号して UTF-8 文字列を返す                                                                          |
| `function` | `export function captureFileSnapshots( filePaths: readonly (string \| null \| undefined)[], ): FileSnapshot[]`                                                   | `src/fileSnapshot.ts`       | 書き換え・新規生成される可能性があるファイル群の実行前状態をメモリへ保存する                                                 |
| `function` | `export function restoreFileSnapshots(snapshots: readonly FileSnapshot[]): void`                                                                                 | `src/fileSnapshot.ts`       | 保存したスナップショットから全対象ファイルを元状態へ復元（または新規ファイルを削除）する                                     |
| `function` | `export function listFilesRecursive(dir: string, root: string = dir): string[]`                                                                                  | `src/packageVerify.ts`      | 指定ディレクトリ配下の全ファイルを POSIX `/` 相対パスの昇順配列で列挙する                                                    |
| `function` | `export function verifyDistExportsSync( options: VerifyDistExportsSyncOptions, ): VerifyDistExportsSyncResult`                                                   | `src/packageVerify.ts`      | `dist/` 配下の公開成果物が最新ビルド結果と一致し、型構文や `.ts` 参照が残留していないことを検証する                          |
| `function` | `export function verifyPackageJsonFiles( options: VerifyPackageJsonFilesOptions, ): VerifyPackageJsonFilesResult`                                                | `src/packageVerify.ts`      | `package.json` の `main` / `module` / `types` / `bin` / `exports` / `files` のリンク切れと公開収録漏れを検証する             |
| `function` | `export function defaultRunCommand( cmd: string[], options: CommandRunOptions, ): CommandResult`                                                                 | `src/processRunner.ts`      | Bun.spawnSync を用いた既定の外部コマンド実行関数                                                                             |
| `function` | `export async function defaultFetchRegistry( url: string, init?:`                                                                                                | `src/processRunner.ts`      | タイムアウト付き `fetch` を用いた既定のレジストリ照会関数                                                                    |
| `function` | `export function runCheckedCommand( runner: CommandRunner, cmd: string[], options: CommandRunOptions, label: string,`                                            | `src/processRunner.ts`      | 外部コマンドを実行し、終了コードが非ゼロの場合は詳細付き例外を送出する                                                       |
| `function` | `export function renderSafeReadmeMarkdown( markdown: string, options: RenderReadmeOptions =`                                                                     | `src/readme.ts`             | Markdown 文字列を XSS 遮断付きの安全な HTML 断片と目次（TOC）へ変換する                                                      |
| `function` | `export function loadAndRenderAppReadme( options: LoadAppReadmeOptions =`                                                                                        | `src/readme.ts`             | 指定ディレクトリ配下の `README.md` を安全に読み込み、HTML と TOC へ変換する                                                  |
| `function` | `export function escapeHtml(text: string): string`                                                                                                               | `src/readmeInline.ts`       | HTML 特殊文字をエスケープする                                                                                                |
| `function` | `export function sanitizeReadmeUrl( rawUrl: string, options: SanitizeReadmeUrlOptions =`                                                                         | `src/readmeInline.ts`       | README 内のリンク・画像 URL を厳格にサニタイズし、危険な URL は `null` を返す                                                |
| `function` | `export function stripHtmlCommentsOutsideFences(markdown: string): string`                                                                                       | `src/readmeInline.ts`       | コードフェンス外の HTML コメント（`<!-- ... -->`）を安全に除去する                                                           |
| `function` | `export function renderInline( text: string, options: RenderReadmeOptions, depth = 0, ): string`                                                                 | `src/readmeInline.ts`       | Markdown インライン記法を安全な HTML 文字列へ変換する                                                                        |
| `function` | `export function extractPlainText(markdownInline: string): string`                                                                                               | `src/readmeInline.ts`       | Markdown インライン文字列からプレーンテキストを抽出する                                                                      |
| `function` | `export function allocateHeadingId( plainText: string, usedIds: Set<string>, ): string`                                                                          | `src/readmeInline.ts`       | 重複しない見出しアンカー ID を割り当てる                                                                                     |
| `function` | `export function buildPreflightSteps( cwd: string, targets: DetectedVersionTargets, config?: ReleaseConfig, ): PreflightStep[]`                                  | `src/release.ts`            | プロジェクト構成に応じた事前検証コマンド一覧を構築する                                                                       |
| `function` | `export function buildPostBumpSteps( cwd: string, targets: DetectedVersionTargets, stagedFiles: readonly string[], skipCheck: boolean,`                          | `src/release.ts`            | バージョン更新・CHANGELOG 生成後に実行するフォーマット・検証コマンド一覧を構築する                                           |
| `function` | `export function resolveSafeOutputPath( cwd: string, relPath: string, ):`                                                                                        | `src/release.ts`            | 出力ファイルパスが `cwd` 配下の安全な相対パス（`.git` 外・先頭 `-` 禁止・Symlink 禁止）であることを検証して解決する          |
| `function` | `export function runRelease(options: ReleaseOptions): void`                                                                                                      | `src/release.ts`            | SemVer バージョン更新またはリリース用タグ作成を実行する                                                                      |
| `function` | `export function runReleaseCli(argv: string[]): void`                                                                                                            | `src/release.ts`            | CLI 引数をパースして `runRelease` を実行する                                                                                 |
| `function` | `export function normalizePosixPath(filePath: string): string`                                                                                                   | `src/releaseGit.ts`         | パス区切りを POSIX `/` 形式へ正規化する                                                                                      |
| `function` | `export function runCmd(cmd: string[], options: ReleaseCmdOptions): string`                                                                                      | `src/releaseGit.ts`         | 外部コマンドを同期実行し、非ゼロ終了時は例外を送出する                                                                       |
| `function` | `export function parsePorcelainStatusZ(output: string): string[]`                                                                                                | `src/releaseGit.ts`         | `git status --porcelain=v1 --untracked-files=all -z` の生出力を POSIX 正規化パス配列へ変換する                               |
| `function` | `export function listDirtyWorkingTreePaths(cwd: string): string[]`                                                                                               | `src/releaseGit.ts`         | 作業ツリーに存在する未コミット変更・未追跡ファイル一覧（POSIX 正規化済み）を返す                                             |
| `function` | `export function ensureCleanWorkingTree(cwd: string): void`                                                                                                      | `src/releaseGit.ts`         | 作業ツリーがクリーンであることを検証し、差分があれば変更一覧を含めて例外を送出する                                           |
| `function` | `export function ensureAttachedBranch(cwd: string): string`                                                                                                      | `src/releaseGit.ts`         | HEAD がブランチにアタッチされていることを検証し、現在ブランチ名を返す                                                        |
| `function` | `export function readCurrentBranchOrNull(cwd: string): string \| null`                                                                                           | `src/releaseGit.ts`         | 現在のブランチ名を取得する（detached HEAD 等で取得できない場合は `null` を返す）                                             |
| `function` | `export function ensureNoLocalTag(cwd: string, tag: string): void`                                                                                               | `src/releaseGit.ts`         | ローカルリポジトリに同名タグが存在しないことを検証する                                                                       |
| `function` | `export function ensureNoRemoteTag(cwd: string, tag: string): void`                                                                                              | `src/releaseGit.ts`         | リモート `origin` に同名タグが存在しないことを検証する                                                                       |
| `function` | `export function isGitTracked(cwd: string, relPath: string): boolean`                                                                                            | `src/releaseGit.ts`         | 指定ファイルが Git 追跡対象かどうかを判定する                                                                                |
| `function` | `export function unstageFilesQuietly( cwd: string, relPaths: readonly string[], ): void`                                                                         | `src/releaseGit.ts`         | ステージング済みの指定ファイルを静かにアンステージする                                                                       |
| `function` | `export function createAnnotatedTag(cwd: string, tag: string): void`                                                                                             | `src/releaseGit.ts`         | 注釈付きタグ（`Release <tag>`）を作成する                                                                                    |
| `function` | `export function pushHead(cwd: string): void`                                                                                                                    | `src/releaseGit.ts`         | 現在ブランチの `HEAD` のみを `origin` へ push する                                                                           |
| `function` | `export function pushHeadAndTagAtomically(cwd: string, tag: string): void`                                                                                       | `src/releaseGit.ts`         | `HEAD` と指定タグを `git push --atomic` の単一コマンドで `origin` へ原子的に push する                                       |
| `function` | `export function formatBumpCompletionMessages( params: BumpCompletionParams, ): string[]`                                                                        | `src/releaseGit.ts`         | バージョン更新完了時の案内メッセージを `--tag`・`--no-push`・現在ブランチに応じて組み立てる                                  |
| `function` | `export function isPrereleaseTag(tag: string): boolean`                                                                                                          | `src/releaseNotes.ts`       | タグ名が SemVer プレリリース形式（`[v]MAJOR.MINOR.PATCH-<tag>.<num>`）かを `parseSemver` ベースで判定する                    |
| `function` | `export function parseCommitLines(input: string): ReleaseCommit[]`                                                                                               | `src/releaseNotes.ts`       | `hash\|subject` 形式の複数行文字列をコミット配列へパースする                                                                 |
| `function` | `export function formatReleaseNotes( commits: readonly ReleaseCommit[], options: FormatReleaseNotesOptions =`                                                    | `src/releaseNotes.ts`       | コミット配列をプレフィックス規約に従って分類し、Markdown 形式のリリースノートを生成する                                      |
| `function` | `export function resolvePreviousStableTag( targetTag: string, mergedTagsSortedDesc: readonly string[], ): string \| null`                                        | `src/releaseNotes.ts`       | 安定版タグ（`vX.Y.Z`）に対して対象タグより古い直前の安定版タグを一覧から解決する                                             |
| `function` | `export function generateReleaseNotesFromGit(options:`                                                                                                           | `src/releaseNotes.ts`       | Git リポジトリの直前タグとの差分からリリースノート Markdown を生成する                                                       |
| `function` | `export function runReleaseNotesCli(argv: string[]): void`                                                                                                       | `src/releaseNotes.ts`       | CLI 引数をパースしてリリースノート生成またはプレリリース判定を実行する                                                       |
| `function` | `export function stripCssComments(css: string): string`                                                                                                          | `src/sanitizeCss.ts`        | CSS コメント（`/* ... *\/`）を安全に除去する                                                                                 |
| `function` | `export function decodeCssEscapes(css: string): string`                                                                                                          | `src/sanitizeCss.ts`        | CSS エスケープシーケンス（`\xx...` 16進エスケープおよび `\c` 文字エスケープ）を復号する                                      |
| `function` | `export function inspectCustomCss( rawCss: string, options: SanitizeCssOptions =`                                                                                | `src/sanitizeCss.ts`        | カスタム CSS をサニタイズし、結果と遮断理由の詳細レポートを返す                                                              |
| `function` | `export function sanitizeCustomCss( rawCss: string, options: SanitizeCssOptions =`                                                                               | `src/sanitizeCss.ts`        | カスタム CSS をサニタイズし、安全な CSS 文字列のみを返す                                                                     |
| `function` | `export function isSafePlainRecord( value: unknown, ): value is Record<string, unknown>`                                                                         | `src/security.ts`           | 値がプロトタイプ汚染キーを含まない安全なプレーンレコードかどうかを判定する                                                   |
| `function` | `export function sanitizeExternalHttpUrl(rawUrl: unknown): string \| undefined`                                                                                  | `src/security.ts`           | 外部由来 URL が安全な `http:` / `https:` URL か検証し、正規化済み URL 文字列を返す                                           |
| `function` | `export function isDisallowedIpv4Octets( octets: [number, number, number, number], ): boolean`                                                                   | `src/security.ts`           | IPv4 アドレスの 4 オクテットがプライベート・ループバック・予約帯域など                                                       |
| `function` | `export function isDisallowedIpv6(address: string): boolean`                                                                                                     | `src/security.ts`           | IPv6 アドレスがループバック・ULA・リンクローカル・IPv4 射影/変換/トンネリング帯域など                                        |
| `function` | `export function isDisallowedRemoteHost(hostname: string): boolean`                                                                                              | `src/security.ts`           | 外部通信先のホスト名がローカル・プライベートネットワーク・予約 IP 等の                                                       |
| `function` | `export function normalizeSecureRemoteOrigin( endpoint: string, serviceLabel = "リモートURL", ): string`                                                         | `src/security.ts`           | リモートサービス URL を検証し、`https://host` 形式のオリジン文字列へ正規化する                                               |
| `function` | `export function assertValidPreTag(preTag: string): string`                                                                                                      | `src/semver.ts`             | プレリリース識別子の形式を検証し、不正な場合は例外を送出する                                                                 |
| `function` | `export function parseSemver(version: string): ParsedVersion`                                                                                                    | `src/semver.ts`             | SemVer 文字列をパースする（`MAJOR.MINOR.PATCH` または `MAJOR.MINOR.PATCH-<tag>.<num>`）                                      |
| `function` | `export function compareSemver(a: string, b: string): number`                                                                                                    | `src/semver.ts`             | 2 つの SemVer 文字列（先頭 `v` あり/なし両対応）を SemVer 2.0.0 準拠で比較する                                               |
| `function` | `export function computeNextVersion( current: string, command: BumpCommand, preTagOverride?: string, options:`                                                   | `src/semver.ts`             | 現在バージョンとコマンドから次の SemVer バージョンを算出する                                                                 |
| `function` | `export function assertSafeGitRef(ref: string, label = "Git 参照"): string`                                                                                      | `src/semver.ts`             | Git 参照名（タグ・ブランチ・コミットハッシュ等）がオプション注入や不正構文を含まないことを検証する                           |
| `function` | `export function resolveSafeRepoPath( cwd: string, relPath: string, label = "パス", ): string`                                                                   | `src/semver.ts`             | リポジトリルート配下に収まる安全な相対パスであることを検証し、解決済み絶対パスを返す                                         |
| `function` | `export async function buildSvelteLibraryExports( config: SvelteLibraryExportsConfig, options: BuildSvelteExportsOptions =`                                      | `src/svelteExports.ts`      | Svelte 5 / TS ライブラリ `src/` から公開用 `dist/` を一時領域で生成・検証し、成功時のみアトミック差し替えする                |
| `function` | `export function createTempDirTracker(): TempDirTracker`                                                                                                         | `src/testing.ts`            | 作成した一時ディレクトリを一括で削除できるトラッカーを生成する                                                               |
| `function` | `export async function withTempDir<T>( prefix: string, fn: (dir: string) => T \| Promise<T>, ): Promise<T>`                                                      | `src/testing.ts`            | 一時ディレクトリを作成してコールバックを実行し、完了／例外時に必ず削除する                                                   |
| `function` | `export function createProxyTrapMock<T extends object>(target: T): T`                                                                                            | `src/testing.ts`            | Svelte 5 の `$state` Proxy と同様に、`structuredClone()` 実行時に `DataCloneError` を送出する                                |
| `function` | `export function assertStructuredCloneable<T>(value: T): T`                                                                                                      | `src/testing.ts`            | 値が `structuredClone()` で安全にクローン可能であることを検証する                                                            |
| `function` | `export function createMemoryStorage(): Storage`                                                                                                                 | `src/testing.ts`            | Web `Storage` インターフェース準拠のインメモリストレージを生成する                                                           |
| `function` | `export function mockFetchSequence( handlers: readonly FetchMockHandler[], ): MockFetchController`                                                               | `src/testing.ts`            | 外部通信を遮断し、指定した順序でレスポンスを返す `fetch` モックをセットする                                                  |
| `function` | `export function readCargoPackageField( cargoTomlContent: string, field: "name" \| "version", ): string \| null`                                                 | `src/versionFiles.ts`       | Cargo.toml の `[package]` セクションから指定キー（`name` / `version`）を読み取る                                             |
| `function` | `export function replaceCargoTomlVersion( cargoTomlContent: string, nextVersion: string, ): string`                                                              | `src/versionFiles.ts`       | Cargo.toml の `[package]` セクション内 `version` 行を書き換えた文字列を返す                                                  |
| `function` | `export function replaceJsonTopLevelVersion( jsonContent: string, nextVersion: string, ): string`                                                                | `src/versionFiles.ts`       | JSON テキスト内のトップレベル `"version"` 文字列値のみを、                                                                   |
| `function` | `export function detectVersionTargets( cwd: string, config?: ReleaseConfig, ): DetectedVersionTargets`                                                           | `src/versionFiles.ts`       | 対象ディレクトリ内のバージョン管理ファイルを自動検出する                                                                     |
| `function` | `export function assertConsistentVersions( targets: DetectedVersionTargets, ): string`                                                                           | `src/versionFiles.ts`       | 存在するすべてのバージョンファイル間でバージョン文字列が一致していることを検証する                                           |
| `function` | `export function readCurrentVersion(targets: DetectedVersionTargets): string`                                                                                    | `src/versionFiles.ts`       | 検出済みターゲットから現在の基準バージョンを読み取る（`package.json` 優先、無ければ `Cargo.toml`）                           |
| `function` | `export function resolveCargoLockPath( cwd: string, cargoDir: string \| null, ): string \| null`                                                                 | `src/versionFiles.ts`       | Cargo.lock の場所を解決する（`cargoDir/Cargo.lock` 優先、無ければ Cargo Workspace ルート `cwd/Cargo.lock` へフォールバック） |
| `function` | `export function extractAppMeta( packageJson: Record<string, unknown>, overrides: Partial<AppMeta> =`                                                            | `src/vite.ts`               | `package.json` から ANKRED 標準のアプリメタ情報を安全に抽出・正規化する                                                      |
| `function` | `export function createAppDefines( options: CreateAppDefinesOptions, ): Record<string, string>`                                                                  | `src/vite.ts`               | Vite の `define` オプションへそのまま展開できる `__APP_*__` 定数マップを生成する                                             |
| `function` | `export function readmeAssetsPlugin( options: string \| ReadmeAssetsPluginOptions =`                                                                             | `src/vite.ts`               | `README/img/` 配下の画像アセットを開発・プレビューサーバー配信およびビルド出力へ同梱する Vite プラグイン                     |

## 5. 品質メトリクス

### 800 行超ファイル警告

- なし（全モジュールが 800 行以下です）

### doc 未記載の公開要素

- なし（全公開要素に doc コメントが記載されています）

<!-- manual:start -->
<!-- ここにリポジトリ固有の設計メモや運用図を追記できます（再生成時に保持されます） -->
<!-- manual:end -->
