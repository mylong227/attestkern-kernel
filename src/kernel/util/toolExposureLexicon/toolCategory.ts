
/** 工具类别：一组语义相近的工具 + 触发它的中英文关键词。 */
export interface ToolCategory {
  /** 类别 id（用于 `reason` 与可观测量，须稳定）。 */
  readonly id: string;
  /** 中文一句话说明该类别的用途（进 `reason`，供人读）。 */
  readonly hint: string;
  /** 触发关键词（中英混排；大小写不敏感）。 */
  readonly keywords: readonly string[];
  /** 归属该类别的工具名（须是 {@link TOOL_NAMES} 的已登记值）。 */
  readonly tools: readonly string[];
}
