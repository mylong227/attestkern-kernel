
/** 可选的记录签名（本实现当前不签发；字段保留以对齐草案）。 */
export interface AatSignature {
  readonly alg: 'Ed25519' | 'ES256';
  readonly signerKid: string;
  readonly value: string;
}
