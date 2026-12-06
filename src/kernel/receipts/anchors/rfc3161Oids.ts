
import type { Rfc3161HashAlgorithm } from "./rfc3161Oids/rfc3161HashAlgorithm.ts";
export type { Rfc3161HashAlgorithm } from "./rfc3161Oids/rfc3161HashAlgorithm.ts";
export type { Rfc3161SignatureAlgorithm } from "./rfc3161Oids/rfc3161SignatureAlgorithm.ts";

import type { Rfc3161SignatureAlgorithm } from "./rfc3161Oids/rfc3161SignatureAlgorithm.ts";

/** OID 与算法映射（纯静态：无状态、不可实例化）。 */
export class Rfc3161Oids {
  /** SHA-256（2.16.840.1.101.3.4.2.1）。 */
  public static readonly SHA256 = '2.16.840.1.101.3.4.2.1';
  /** SHA-384（2.16.840.1.101.3.4.2.2）。 */
  public static readonly SHA384 = '2.16.840.1.101.3.4.2.2';
  /** SHA-512（2.16.840.1.101.3.4.2.3）。 */
  public static readonly SHA512 = '2.16.840.1.101.3.4.2.3';
  /** sha256WithRSAEncryption（1.2.840.113549.1.1.11）。 */
  public static readonly RSA_SHA256 = '1.2.840.113549.1.1.11';
  /** sha384WithRSAEncryption（1.2.840.113549.1.1.12）。 */
  public static readonly RSA_SHA384 = '1.2.840.113549.1.1.12';
  /** sha512WithRSAEncryption（1.2.840.113549.1.1.13）。 */
  public static readonly RSA_SHA512 = '1.2.840.113549.1.1.13';
  /** ecdsa-with-SHA256（1.2.840.10045.4.3.2）。 */
  public static readonly ECDSA_SHA256 = '1.2.840.10045.4.3.2';
  /** ecdsa-with-SHA384（1.2.840.10045.4.3.3）。 */
  public static readonly ECDSA_SHA384 = '1.2.840.10045.4.3.3';
  /** ecdsa-with-SHA512（1.2.840.10045.4.3.4）。 */
  public static readonly ECDSA_SHA512 = '1.2.840.10045.4.3.4';
  /** id-signedData（1.2.840.113549.1.7.2）：TimeStampToken 的 ContentInfo 类型。 */
  public static readonly SIGNED_DATA = '1.2.840.113549.1.7.2';
  /** id-ct-TSTInfo（1.2.840.113549.1.9.16.1.4）：eContentType。 */
  public static readonly TST_INFO = '1.2.840.113549.1.9.16.1.4';
  /** id-messageDigest（1.2.840.113549.1.9.4）：signedAttrs 的 eContent 绑定属性。 */
  public static readonly MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
  /** id-contentType（1.2.840.113549.1.9.3）：signedAttrs 的内容类型属性。 */
  public static readonly CONTENT_TYPE = '1.2.840.113549.1.9.3';
  /** id-pkix-ocsp-basic（1.3.6.1.5.5.7.48.1.1）：OCSP BasicResponse。 */
  public static readonly OCSP_BASIC = '1.3.6.1.5.5.7.48.1.1';

  private static readonly HASHES: Readonly<Record<string, Rfc3161HashAlgorithm>> = {
    [Rfc3161Oids.SHA256]: { hash: 'sha256', bytes: 32 },
    [Rfc3161Oids.SHA384]: { hash: 'sha384', bytes: 48 },
    [Rfc3161Oids.SHA512]: { hash: 'sha512', bytes: 64 },
  };

  private static readonly SIGNATURES: Readonly<Record<string, Rfc3161SignatureAlgorithm>> = {
    [Rfc3161Oids.RSA_SHA256]: { hash: 'sha256', scheme: 'rsa' },
    [Rfc3161Oids.RSA_SHA384]: { hash: 'sha384', scheme: 'rsa' },
    [Rfc3161Oids.RSA_SHA512]: { hash: 'sha512', scheme: 'rsa' },
    [Rfc3161Oids.ECDSA_SHA256]: { hash: 'sha256', scheme: 'ecdsa' },
    [Rfc3161Oids.ECDSA_SHA384]: { hash: 'sha384', scheme: 'ecdsa' },
    [Rfc3161Oids.ECDSA_SHA512]: { hash: 'sha512', scheme: 'ecdsa' },
  };

  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 摘要算法 OID → 摘要算法（messageImprint / CMS digestAlgorithm 共用）。
   * @param oid 点分 OID。
   * @returns 映射结果；不支持时 undefined（由调用方给出 `ANCHOR_UNSUPPORTED_HASH`）。
   */
  public static hashOf(oid: string): Rfc3161HashAlgorithm | undefined {
    return Rfc3161Oids.HASHES[oid];
  }

  /**
   * CMS 签名算法 OID → 摘要 + 密钥类型。
   * @param oid 点分 OID。
   * @returns 映射结果；不支持时 undefined（fail-closed，不做等价猜测）。
   */
  public static signatureOf(oid: string): Rfc3161SignatureAlgorithm | undefined {
    return Rfc3161Oids.SIGNATURES[oid];
  }
}
