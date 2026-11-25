
/** CMS 签名算法（摘要 + 密钥类型；PKCS#1 v1.5 与 ECDSA 都由 node:crypto 的 verify 承载）。 */
export interface Rfc3161SignatureAlgorithm {
  /** 签名内嵌的摘要算法。 */
  readonly hash: 'sha256' | 'sha384' | 'sha512';
  /** 密钥类型（仅用于问题信息，不改变 verify 调用）。 */
  readonly scheme: 'rsa' | 'ecdsa';
}
