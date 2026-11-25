
/** 常驻指令加载结果。 */
export interface ProjectInstructionsResult {
  /** 拼装后的指令正文（已按层级排序、已套用容量上限）。 */
  readonly content: string;
  /** 实际纳入的文件（相对或绝对路径，按纳入顺序）。 */
  readonly sources: readonly string[];
  /** 是否因超出上限被截断。 */
  readonly truncated: boolean;
}
