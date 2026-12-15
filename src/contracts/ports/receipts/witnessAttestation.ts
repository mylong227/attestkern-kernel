/** 外部见证者对回执摘要的一次签署（含可离线复核的证明）。 */
export interface WitnessAttestation {
  readonly witnessId: string;
  /** 被见证的摘要（hex）。 */
  readonly summaryHash: string;
  /** 见证者签名（hex，HMAC 或透明日志 inclusion proof 编码）。 */
  readonly proof: string;
  readonly attestedAt: string;
  /** 透明日志索引（可选；Rekor 场景提供）。 */
  readonly logIndex?: number | undefined;
}
