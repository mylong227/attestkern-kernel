import { RewardCoverageReport } from "../rewardCoverageMeter.ts";

/** 单桶覆盖率条目（体检报告明细）。 */
export interface BucketCoverageEntry {
  /** 工况桶键。 */
  readonly bucket: string;
  /** 该桶样本数。 */
  readonly samples: number;
  /** 该桶真实可验证判定占比（0..1）。 */
  readonly coverage: number;
  /** 该桶完整覆盖率报告（含诚实表述）。 */
  readonly report: RewardCoverageReport;
}
