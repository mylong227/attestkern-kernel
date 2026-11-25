
/** 遍历结果。 */
export interface WorkspaceWalkResult {
  /** 相对工作区的 POSIX 路径（字典序）。 */
  readonly files: readonly string[];
  /** 是否因 `maxFiles` 上限被截断（调用方应把它转达给模型，不要静默丢弃）。 */
  readonly truncated: boolean;
}
