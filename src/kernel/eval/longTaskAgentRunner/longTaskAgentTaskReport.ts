import type { AbSummary } from "../abMetrics.ts";
import type { LongTaskRun } from '../longTaskCatalog/longTaskRun.ts';

/** 单任务报告。 */
export interface LongTaskAgentTaskReport {
  /** 任务 id。 */
  readonly id: string;
  /** 难度分档（R5）：随任务 JSON 的 tier（缺省 L1）。 */
  readonly tier: 'L1' | 'L2' | 'L3';
  /** 该任务的结算（pass@1 / pass@k / pass^k / tokens），单次 k 的方差一目了然。 */
  readonly summary: AbSummary;
  /** 该任务的 k 次运行。 */
  readonly runs: readonly LongTaskRun[];
}
