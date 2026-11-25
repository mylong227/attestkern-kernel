
/** 一条成功工具结果的证据视图（工具名 + 输出）。 */
export interface CitationSuccess {
  /** 工具名（`TOOL_NAMES` 的值；触发面判据见 `FILE_WRITE_TOOL_NAMES`）。 */
  readonly toolName: string;
  /** 工具结果输出（可选）：用于核对模型引用的结果 id 是否真实出现过。 */
  readonly output?: string | undefined;
}
