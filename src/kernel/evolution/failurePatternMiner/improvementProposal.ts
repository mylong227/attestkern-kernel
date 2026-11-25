
/** 改进提案（频率超阈值的签名升格）。 */
export interface ImprovementProposal {
  /** 签名键。 */
  readonly signatureKey: string;
  /** 出现次数。 */
  readonly occurrences: number;
  /** 提案摘要（防再犯方向）。 */
  readonly summary: string;
  /** 采纳状态与证据（采纳时填）。 */
  readonly adopted?: { readonly evidence: string };
}
