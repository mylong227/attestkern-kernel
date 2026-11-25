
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
