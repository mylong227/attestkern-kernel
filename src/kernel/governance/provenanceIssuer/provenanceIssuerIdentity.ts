
/** 签发方身份（只要求两件；`Ed25519AgentIdentity` 直接满足）。 */
export interface ProvenanceIssuerIdentity {
  /** 公钥（`ssh-ed25519 …`）。 */
  readonly publicKeySsh: () => string;
  /** 对规范化正文签名（base64）。 */
  readonly sign: (payload: string) => string;
}
