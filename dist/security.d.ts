/** プロトタイプ汚染を引き起こす危険なオブジェクトキー集合 */
export declare const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string>;

/** 値がプロトタイプ汚染キーを含まない安全なプレーンレコードかどうかを判定する */
export declare function isSafePlainRecord(
  value: unknown,
): value is Record<string, unknown>;

/** 外部由来 URL が安全な `http:` / `https:` URL か検証し、正規化済み URL 文字列を返す */
export declare function sanitizeExternalHttpUrl(
  rawUrl: unknown,
): string | undefined;

/** IPv4 アドレスの 4 オクテットが禁止帯域かどうかを判定する */
export declare function isDisallowedIpv4Octets(
  octets: [number, number, number, number],
): boolean;

/** IPv6 アドレスが禁止帯域かどうかを判定する */
export declare function isDisallowedIpv6(address: string): boolean;

/** 外部通信先のホスト名が禁止宛先かどうかを判定する */
export declare function isDisallowedRemoteHost(hostname: string): boolean;

/** リモートサービス URL を検証し、`https://host` 形式のオリジン文字列へ正規化する */
export declare function normalizeSecureRemoteOrigin(
  endpoint: string,
  serviceLabel?: string,
): string;
