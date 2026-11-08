/**
 * RFC 3161 / CMS 用到的 OID 与摘要/签名算法映射（**单一事实源**）。
 *
 * 支持范围按复核器口径收敛（fail-closed：不认识的 OID 一律 `ANCHOR_UNSUPPORTED_HASH`，
 * 绝不做「猜测等价」）：
 *  - messageImprint 摘要：SHA-256 / SHA-384 / SHA-512；
 *  - CMS 签名：sha256/384/512WithRSAEncryption（PKCS#1 v1.5）与 ecdsa-with-SHA256/384/512。
 *
 * 刻意**不**支持：MD5/SHA-1（已知碰撞/弱摘要）、RSA-PSS、DSA、Ed25519 CMS 签名
 * （RFC 3161 实践罕见；未实现就不假装认识）。证书链/CRL 的 OID 不在此表——本类只做
 * 「算法标识 → node:crypto 参数」的映射。
 */

/** 摘要算法（node:crypto 名称 + 输出字节数）。 */
export interface Rfc3161HashAlgorithm {
  /** node:crypto `createHash` 名称。 */
  readonly hash: 'sha256' | 'sha384' | 'sha512';
  /** 摘要输出字节数（校验 messageImprint 长度用）。 */
  readonly bytes: number;
}

/** CMS 签名算法（摘要 + 密钥类型；PKCS#1 v1.5 与 ECDSA 都由 node:crypto 的 verify 承载）。 */
export interface Rfc3161SignatureAlgorithm {
  /** 签名内嵌的摘要算法。 */
  readonly hash: 'sha256' | 'sha384' | 'sha512';
  /** 密钥类型（仅用于问题信息，不改变 verify 调用）。 */
  readonly scheme: 'rsa' | 'ecdsa';
}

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
