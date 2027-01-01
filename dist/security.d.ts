/**
 * 共通セキュリティ検証ヘルパー (`@ankred/toolkit-dev/security`)
 *
 * URL スキーム・SSRF（プライベート／ループバック／予約 IP）防御および プロトタイプ汚染防御を提供する。外部ランタイム依存および `Bun.`
 * グローバル非依存。
 */
/** プロトタイプ汚染を引き起こす危険なオブジェクトキー集合 */
export declare const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string>;
/** 値がプロトタイプ汚染キーを含まない安全なプレーンレコードかどうかを判定する */
export declare function isSafePlainRecord(
  value: unknown,
): value is Record<string, unknown>;
/**
 * 外部由来 URL が安全な `http:` / `https:` URL か検証し、正規化済み URL 文字列を返す
 *
 * `javascript:` / `vbscript:` / `data:` / プロトコル相対 (`//`) / 認証情報付き / バックスラッシュ /
 * 制御文字を含む URL は `undefined` で拒否する。
 */
export declare function sanitizeExternalHttpUrl(
  rawUrl: unknown,
): string | undefined;
/** IPv4 アドレスの 4 オクテットがプライベート・ループバック・予約帯域など SSRF リスクのある禁止帯域かどうかを判定する */
export declare function isDisallowedIpv4Octets(
  octets: [number, number, number, number],
): boolean;
/** IPv6 アドレスがループバック・ULA・リンクローカル・IPv4 射影/変換/トンネリング帯域など SSRF リスクのある禁止帯域かどうかを判定する */
export declare function isDisallowedIpv6(address: string): boolean;
/** 外部通信先のホスト名がローカル・プライベートネットワーク・予約 IP 等の 禁止宛先かどうかを判定する */
export declare function isDisallowedRemoteHost(hostname: string): boolean;
/**
 * リモートサービス URL を検証し、`https://host` 形式のオリジン文字列へ正規化する
 *
 * `https:` のみ許可（スキーム省略時は `https://` を補完）し、 認証情報付き URL およびローカル・プライベート宛て（SSRF
 * リスク）を拒否する。
 */
export declare function normalizeSecureRemoteOrigin(
  endpoint: string,
  serviceLabel?: string,
): string;
