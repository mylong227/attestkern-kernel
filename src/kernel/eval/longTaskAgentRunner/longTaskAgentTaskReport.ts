import type { AbSummary } from "../abMetrics.ts";
import { type LongTaskRun } from "../longTaskCatalog.ts";

/** 单任务报告。 */
export interface LongTaskAgentTaskReport {
  /** 任务 id。 */
  readonly id: string;
  /** 该任务的结算（pass@1 / pass@k / pass^k / tokens），单次 k 的方差一目了然。 */
  readonly summary: AbSummary;
  /** 该任务的 k 次运行。 */
  readonly runs: readonly LongTaskRun[];
}
