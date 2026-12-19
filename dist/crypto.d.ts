/** PBKDF2-HMAC-SHA-256 の既定反復回数 */
export declare const DEFAULT_PBKDF2_ITERATIONS: number;

/** AES-256-GCM の既定 IV バイト長（96 bit） */
export declare const AES_GCM_IV_LENGTH: number;

/** PBKDF2 既定ソルトバイト長（128 bit） */
export declare const DEFAULT_PBKDF2_SALT_LENGTH: number;

/** PBKDF2 鍵導出オプション */
export interface Pbkdf2DeriveOptions {
  iterations?: number;
  lengthBits?: 128 | 192 | 256;
}

/** AES-256-GCM 暗号化結果ペイロード（Base64URL エンコード文字列） */
export interface AesGcmEncryptedPayload {
  alg: "A256GCM";
  iv: string;
  ciphertext: string;
  salt?: string;
  iterations?: number;
}

/** AES-256-GCM 暗号化・復号オプション */
export interface AesGcmOptions {
  additionalData?: Uint8Array;
  iterations?: number;
}

/** バイト列を標準 Base64 文字列へエンコードする */
export declare function bytesToBase64(bytes: Uint8Array): string;

/** 標準 Base64 文字列をバイト列へデコードする */
export declare function base64ToBytes(base64: string): Uint8Array;

/** バイト列を Base64URL（パディングなし）文字列へエンコードする */
export declare function bytesToBase64Url(bytes: Uint8Array): string;

/** Base64URL 文字列をバイト列へデコードする */
export declare function base64UrlToBytes(base64Url: string): Uint8Array;

/** 2 つの文字列またはバイト列を定数時間で比較する */
export declare function constantTimeEqual(
  a: string | Uint8Array,
  b: string | Uint8Array,
): boolean;

/** PBKDF2-HMAC-SHA-256 を用いてパスワードとソルトから AES-GCM 用の CryptoKey を導出する */
export declare function derivePbkdf2Key(
  password: string,
  salt: Uint8Array,
  options?: Pbkdf2DeriveOptions,
): Promise<CryptoKey>;

/** PBKDF2-HMAC-SHA-256 を用いてパスワードから生のバイト列を導出する */
export declare function derivePbkdf2Bytes(
  password: string,
  salt: Uint8Array,
  options?: Pbkdf2DeriveOptions,
): Promise<Uint8Array>;

/** AES-256-GCM で文字列またはバイト列を暗号化する */
export declare function encryptAesGcm(
  plaintext: string | Uint8Array,
  keyOrPassword: CryptoKey | string,
  options?: AesGcmOptions,
): Promise<AesGcmEncryptedPayload>;

/** AES-256-GCM ペイロードを復号してバイト列を返す */
export declare function decryptAesGcmBytes(
  payload: AesGcmEncryptedPayload,
  keyOrPassword: CryptoKey | string,
  options?: AesGcmOptions,
): Promise<Uint8Array>;

/** AES-256-GCM ペイロードを復号して UTF-8 文字列を返す */
export declare function decryptAesGcmText(
  payload: AesGcmEncryptedPayload,
  keyOrPassword: CryptoKey | string,
  options?: AesGcmOptions,
): Promise<string>;
