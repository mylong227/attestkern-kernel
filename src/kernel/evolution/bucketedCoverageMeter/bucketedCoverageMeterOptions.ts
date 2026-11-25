import type { CoverageBucketKey } from "./coverageBucketKey.ts";

/** 分桶覆盖率计量器选项。 */
export interface BucketedCoverageMeterOptions {
  /** 工况桶键派生（缺省 = 候选 `meta.source` 的算子前缀，无来源归 `unknown`）。 */
  readonly bucketFor?: CoverageBucketKey | undefined;
}
