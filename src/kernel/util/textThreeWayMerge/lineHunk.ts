
/** 单个行级编辑段：base[start:end] 被 other[otherStart:otherEnd] 替换。 */
export interface LineHunk {
  readonly baseStart: number;
  readonly baseEnd: number;
  readonly otherStart: number;
  readonly otherEnd: number;
}
