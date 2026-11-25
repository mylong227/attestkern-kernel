
/** 单个字符级编辑段。 */
export interface CharHunk {
  readonly baseStart: number;
  readonly baseEnd: number;
  readonly otherStart: number;
  readonly otherEnd: number;
}
