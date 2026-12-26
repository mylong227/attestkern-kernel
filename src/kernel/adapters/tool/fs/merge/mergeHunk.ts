/** 在共同祖先上以一侧的 [otherStart, otherEnd) 替换 [baseStart, baseEnd)。 */
export interface MergeHunk {
  readonly side: 'ours' | 'theirs';
  readonly baseStart: number;
  readonly baseEnd: number;
  readonly otherStart: number;
  readonly otherEnd: number;
}
