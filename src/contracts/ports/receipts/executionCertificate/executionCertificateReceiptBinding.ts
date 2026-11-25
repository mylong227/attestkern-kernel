
/** 回执链绑定（可选：未启用回执时缺省）。 */
export interface ExecutionCertificateReceiptBinding {
  /** 链身份。 */
  readonly issuerId: string;
  /** 回执条数。 */
  readonly receiptCount: number;
  /** 尾条 payloadHash（使事件流与回执链尾绑定）。 */
  readonly tailHash: string;
  /** Optional Merkle root for private receipt inclusion proofs. */
  readonly merkleRoot?: string | undefined;
}
