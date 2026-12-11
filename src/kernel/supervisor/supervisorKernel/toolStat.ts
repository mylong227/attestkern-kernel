/** 单工具统计（滑动窗口 + 连续失败计数 + 最近失败时刻）。 */
export interface ToolStat {
  /** 滑动窗口（true=成功，false=失败），仅保留最近 windowSize 条。 */
  window: boolean[];
  /** 当前连续失败计数（成功即清零）。 */
  consecutiveFailures: number;
  /** 最近一次失败的时刻（毫秒；从未失败为 0）。用于失败样本过期判定。 */
  lastFailureAt: number;
  /** 最近一次错误（若有）。 */
  lastError?: string;
}
