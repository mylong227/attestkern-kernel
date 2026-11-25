
/** 签名信封。 */
export interface DelegationSignature {
  readonly alg: 'Ed25519';
  readonly kid: string;
  /** base64（与 `AgentIdentityPort.sign` 同编码）。 */
  readonly sig: string;
}
