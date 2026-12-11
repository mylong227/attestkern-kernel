import type { LongTaskAggregate } from '../longTaskCatalog/longTaskAggregate.ts';
import type { LongTaskFailureBreakdown } from '../longTaskCatalog/longTaskFailureBreakdown.ts';
import type { LongTaskAgentTaskReport } from "./longTaskAgentTaskReport.ts";

/** 整体报告。 */
export interface LongTaskAgentReport {
  /** 逐任务结果。 */
  readonly tasks: readonly LongTaskAgentTaskReport[];
  /** pass@1 / pass@k / pass^k 与 token 口径。 */
  readonly aggregate: LongTaskAggregate;
  /** 失败模式拆解。 */
  readonly breakdown: LongTaskFailureBreakdown;
  /** 按难度分档聚合（R5 证据链：区分度判据 = L2/L3 档 pass@1 < 1.0）。 */
  readonly tiers: Readonly<Partial<Record<'L1' | 'L2' | 'L3', LongTaskAggregate>>>;
}
