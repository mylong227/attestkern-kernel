
/** 从 head 里提取出的关键工作状态。 */
export interface CompactionHeadState {
  /** 已改文件路径（去重，保持首现顺序）。 */
  readonly editedFiles: readonly string[];
  /** 执行过的命令（去重，单行截断）。 */
  readonly commands: readonly string[];
  /** 最后一次 todo_write 的未完成项描述。 */
  readonly openTodos: readonly string[];
}
