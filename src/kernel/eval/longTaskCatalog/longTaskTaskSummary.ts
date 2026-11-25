import { type AbSummary } from "../abMetrics.ts";
import type { LongTaskRun } from "./longTaskRun.ts";

/** 单任务汇总（口径来自 AbMetrics，不复制公式）。 */
export interface LongTaskTaskSummary {
  /** 任务 id。 */
  readonly id: string;
  /** k 次运行。 */
  readonly runs: readonly LongTaskRun[];
  /** 复用 AbMetrics 的汇总（pass@k / pass^k / tokensPerSolved）。 */
  readonly summary: AbSummary;
}
