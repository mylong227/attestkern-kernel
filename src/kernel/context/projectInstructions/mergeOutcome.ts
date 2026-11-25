
/** 合并中间结果（字节数随合并递增，供 `llms.txt` 段落复用同一预算）。 */
export interface MergeOutcome {
  /** 已纳入的正文片段（含来源注释头）。 */
  readonly sections: string[];
  /** 已纳入的文件路径（按纳入顺序）。 */
  readonly sources: readonly string[];
  /** 已用字节数。 */
  readonly usedBytes: number;
  /** 是否因超出上限被截断。 */
  readonly truncated: boolean;
}
