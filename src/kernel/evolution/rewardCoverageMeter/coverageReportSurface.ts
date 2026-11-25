
/**
 * 覆盖率报告的最小面（全局口径与分桶口径共用）。
 *
 * 为什么抽这一层：晋升闸只关心「覆盖率的**保守取值** + 诚实表述」两件事——闸不该知道
 * 口径是全局还是分桶。分桶口径把 `coverage` 定为**最差桶**覆盖率（见 `bucketedCoverageMeter.ts`），
 * 因此换口径不需要改闸的一行代码，闸自动变得更保守。
 */
export interface CoverageReportSurface {
  /** 覆盖率（全局口径 = 全体样本；分桶口径 = 最差工况桶）。 */
  readonly coverage: number;
  /** 覆盖率诚实表述（低于阈值时为显式降级措辞）。 */
  readonly honestNote: string;
  /** 最差工况桶键（全局口径计量器为 undefined）。 */
  readonly worstBucket?: string | undefined;
  /** 逐桶覆盖率明细（全局口径计量器为 undefined）。 */
  readonly bucketCoverage?:
    | readonly {
        readonly bucket: string;
        readonly samples: number;
        readonly coverage: number;
      }[]
    | undefined;
}
