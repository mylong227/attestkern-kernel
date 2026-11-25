
/** 达成判定的机械证据（VER-03）：先由代码否掉“没有成功工具”的回合，再让模型判语义。 */
export interface GoalCheckContext {
  /** 机械证据是否通过；false 时**不调用模型**，直接判未达成（fail-closed）。 */
  readonly mechanicallyVerified?: boolean | undefined;
  /** 可复核的成功工具清单（作为模型判定的证据）。 */
  readonly evidence?: string | undefined;
}
