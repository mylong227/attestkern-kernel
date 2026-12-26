/** 两侧都修改的区间，起点包含、终点不含。 */
export interface MergeOverlap {
  readonly start: number;
  readonly end: number;
  readonly ours: readonly string[];
  readonly theirs: readonly string[];
}
