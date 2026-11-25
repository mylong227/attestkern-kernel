import { type LongTaskAggregate,type LongTaskFailureBreakdown } from "../longTaskCatalog.ts";
import type { LongTaskAgentTaskReport } from "./longTaskAgentTaskReport.ts";

/** 整体报告。 */
export interface LongTaskAgentReport {
  /** 逐任务结果。 */
  readonly tasks: readonly LongTaskAgentTaskReport[];
  /** pass@1 / pass@k / pass^k 与 token 口径。 */
  readonly aggregate: LongTaskAggregate;
  /** 失败模式拆解。 */
  readonly breakdown: LongTaskFailureBreakdown;
}
