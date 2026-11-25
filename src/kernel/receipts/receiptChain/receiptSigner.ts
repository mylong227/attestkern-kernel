
/** 回执签发方端口：覆盖 payload 字节，产出签名块（无信任根的部署不注入本端口）。 */
export interface ReceiptSigner {
  /** 密钥标识。 */
  readonly kid: string;
  /** 签名算法标识。 */
  readonly alg: 'EdDSA' | 'ES256';
  /** 对 payload 规范化字节签名。 */
  sign(payloadBytes: Uint8Array): Promise<Uint8Array>;
}
