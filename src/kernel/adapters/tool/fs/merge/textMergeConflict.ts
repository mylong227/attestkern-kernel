
/** 合并冲突（base 行号 0 起；对外文案时转 1 起）。 */
export interface TextMergeConflict {
  /** 冲突在 base 中的起始行（0 起，含）。 */
  readonly baseStart: number;
  /** 冲突在 base 中的结束行（0 起，不含）。 */
  readonly baseEnd: number;
  /** 我方在该区间的结果（截断后的可读片段）。 */
  readonly ours: string;
  /** 对方在该区间的结果（截断后的可读片段）。 */
  readonly theirs: string;
}
