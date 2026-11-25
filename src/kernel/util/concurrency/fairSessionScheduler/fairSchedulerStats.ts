
/** 观测快照。 */
export interface FairSchedulerStats {
  /** 并发上限。 */
  readonly limit: number;
  /** 正在执行的任务数。 */
  readonly active: number;
  /** 正在排队的任务数。 */
  readonly waiting: number;
  /** 历史峰值并发。 */
  readonly peakActive: number;
  /** 累计调度次数。 */
  readonly dispatched: number;
  /** 当前系统虚拟时间（单调递增）。 */
  readonly virtualTime: number;
  /** 当前仍有状态的会话数。 */
  readonly sessions: number;
}
