
/** 签名块（有信任根时才存在）。 */
export interface ReceiptSignature {
  /**
   * 签名覆盖范围版本。
   *
   * - `2`：签名输入 = `JCS({ v: 2, alg, kid, payload })`——信封头（算法/密钥标签）也在签名内，
   *   改标签即验败；
   * - 缺省（历史 v1）：签名输入 = `JCS(payload)`（仅为旧存档回放兼容）。
   *
   * 验签方**不得**在 `version === 2` 时回退到 v1 口径，否则「剥掉版本字段」就是降级攻击。
   */
  readonly version?: 1 | 2;
  /** 签名算法：EdDSA（Ed25519）或 ES256（P-256）。 */
  readonly alg: 'EdDSA' | 'ES256';
  /** 密钥标识（信任根里查 kid 得公钥）。 */
  readonly kid: string;
  /** 签名值（base64url；输入见 {@link version}）。 */
  readonly value: string;
}
