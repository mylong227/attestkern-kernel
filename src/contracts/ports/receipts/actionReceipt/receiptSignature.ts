
/** 签名块（有信任根时才存在）。 */
export interface ReceiptSignature {
  /** 签名算法：EdDSA（Ed25519）或 ES256（P-256）。 */
  readonly alg: 'EdDSA' | 'ES256';
  /** 密钥标识（信任根里查 kid 得公钥）。 */
  readonly kid: string;
  /** 覆盖 `payload` 的签名值（base64url，输入 = utf8(JCS(payload))）。 */
  readonly value: string;
}
