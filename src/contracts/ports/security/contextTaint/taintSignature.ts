
/** 签名信封（Ed25519；JCS 规范化后签名）。 */
export interface TaintSignature {
  readonly alg: 'Ed25519';
  readonly kid: string;
  /** base64（`AgentIdentityPort.sign` 的同一编码）。 */
  readonly sig: string;
}
