/** 能力格的证据：受控测试或真实验证的用例标识、ISO 日期与可选说明（限制、适用范围）。 */
export interface ModelCapabilityEvidence {
  readonly test: string;
  readonly at: string;
  readonly note?: string | undefined;
}
