import type { RewardVerdict } from "../../../contracts/ports/runtime/evolution/rewardVerdict.ts";
import type { CoverageReportSurface } from "./coverageReportSurface.ts";
import type { CoverageSnapshot } from "./coverageSnapshot.ts";

/**
 * 覆盖率计量面（`RewardCoverageMeter` 与 `BucketedCoverageMeter` 结构性满足）：
 * 晋升闸只依赖本面，口径可换而闸不变。
 */
export interface CoverageMeter {
  /** 把带明细的探针包成数值奖励（逐样本记账；fail-closed 同原口径）。 */
  wrap(probe: {
    verify(candidate: unknown): Promise<RewardVerdict>;
  }): (candidate: unknown) => Promise<number>;
  /** 出覆盖率体检报告（口径由实现决定）。 */
  report(): CoverageReportSurface;
  /** 当前累计计数快照（供 `reportDelta` 做轮次差分）。 */
  snapshot(): CoverageSnapshot;
  /**
   * 出“自 `since` 以来”的覆盖率报告；不重置计量器。
   * @param since 上一轮结束时的 `snapshot()`
   */
  reportDelta(since: CoverageSnapshot): CoverageReportSurface;
}
