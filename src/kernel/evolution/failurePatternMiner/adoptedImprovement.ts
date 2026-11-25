
/** 已采纳台账条目。 */
export interface AdoptedImprovement {
  /** 签名键。 */
  readonly signatureKey: string;
  /** 提案摘要。 */
  readonly summary: string;
  /** 采纳证据（提交哈希 / 门禁项名 / 检测器类名——可追溯）。 */
  readonly evidence: string;
}
