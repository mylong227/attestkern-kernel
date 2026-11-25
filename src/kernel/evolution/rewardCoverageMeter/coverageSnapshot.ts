
/** 覆盖率累计计数快照（分桶口径带逐桶计数）。 */
export interface CoverageSnapshot {
  readonly samples: number;
  readonly verified: number;
  readonly buckets?: readonly {
    readonly bucket: string;
    readonly samples: number;
    readonly verified: number;
  }[];
}
