import type { CoverageReportSurface } from "../rewardCoverageMeter.ts";
import { RewardCoverageReport } from "../rewardCoverageMeter.ts";
import type { BucketCoverageEntry } from "./bucketCoverageEntry.ts";

/** 分桶覆盖率体检报告值对象（闸只认 {@link CoverageReportSurface} 的保守取值与诚实表述）。 */
export class BucketedCoverageReport implements CoverageReportSurface {
  /** 全局口径报告（全体样本，保留供对照与观测）。 */
  public readonly global: RewardCoverageReport;
  /** 逐桶明细（覆盖率升序，同覆盖率按桶键升序 —— 确定性）。 */
  public readonly buckets: readonly BucketCoverageEntry[];

  /**
   * @param global 全局口径报告
   * @param buckets 逐桶明细（调用方保证已按最差优先排序）
   */
  public constructor(global: RewardCoverageReport, buckets: readonly BucketCoverageEntry[]) {
    this.global = global;
    this.buckets = buckets;
  }

  /** 最差工况桶的报告（无桶时为 undefined；覆盖率并列取字典序最小桶）。 */
  public get worst(): RewardCoverageReport | undefined {
    return this.buckets[0]?.report;
  }

  /** 最差工况桶键（无桶时为 undefined）。 */
  public get worstBucket(): string | undefined {
    return this.buckets[0]?.bucket;
  }

  /** 闸用覆盖率：最差桶口径（无桶退化为全局）。 */
  public get coverage(): number {
    return this.worst?.coverage ?? this.global.coverage;
  }

  /** 诚实表述：点名最差桶 + 沿用既有降级措辞（诚实口径只有一处实现）。 */
  public get honestNote(): string {
    const base = (this.worst ?? this.global).honestNote;
    return this.worstBucket === undefined ? base : `最差工况桶 ${String(this.worstBucket)}：${String(base)}`;
  }

  /** 逐桶覆盖率明细（闸与观测的共用形状）。 */
  public get bucketCoverage(): readonly {
    readonly bucket: string;
    readonly samples: number;
    readonly coverage: number;
  }[] {
    return this.buckets.map((b) => ({
      bucket: b.bucket,
      samples: b.samples,
      coverage: b.coverage,
    }));
  }
}
