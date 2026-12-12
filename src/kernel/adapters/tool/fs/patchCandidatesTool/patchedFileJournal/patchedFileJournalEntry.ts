/** 恢复日志里的一条目标记录。 */
export interface PatchedFileJournalEntry {
  /** 目标相对路径（工作区内）。 */
  readonly target: string;
  /** 试跑前的内容（null = 文件原本不存在）。 */
  readonly original: string | null;
  /** 候选写入的内容（崩溃恢复的识别依据）。 */
  readonly patched: string;
}
