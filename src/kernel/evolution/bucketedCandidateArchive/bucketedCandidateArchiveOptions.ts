
/** 分桶候选档案选项。 */
export interface BucketedCandidateArchiveOptions {
  /** 每工况桶保留精英上限（默认 4；超出淘汰桶内低分者，防无界膨胀）。 */
  readonly maxPerBucket?: number | undefined;
}
