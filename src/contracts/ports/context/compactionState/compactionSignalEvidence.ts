
/** 压缩触发信号证据（alpha.21 持久化面）：触发判定的四类信号随游标落盘（shadow，不改时机）。 */
export interface CompactionSignalEvidence {
  /** 估算 token / 生效预算。 */
  readonly budgetRatio: number;
  /** user 消息条数（轮数下界）。 */
  readonly turns: number;
  /** 工具消息字符数 / 全部消息字符数。 */
  readonly toolResultShare: number;
  /** 重复（工具 + 目标）调用数 / 总调用数。 */
  readonly repetitionRate: number;
  /** 组合规则（参考实现）是否建议触发。 */
  readonly combinedWouldTrigger: boolean;
}
