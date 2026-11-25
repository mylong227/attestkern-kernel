
/** 四类触发信号与组合规则的参考判定。 */
export interface CompactionTriggerSignalsResult {
  /** 估算 token / 生效预算（现行阈值即 ≥0.8）。 */
  readonly budgetRatio: number;
  /** user 消息条数（会话轮数下界）。 */
  readonly turns: number;
  /** tool 消息字符数 / 全部消息字符数。 */
  readonly toolResultShare: number;
  /** 重复（工具+目标）调用数 / 总调用数。 */
  readonly repetitionRate: number;
  /** 组合规则（参考实现）是否建议触发——shadow，不改变实际决策。 */
  readonly combinedWouldTrigger: boolean;
}
