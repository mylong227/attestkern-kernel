
/**
 * 工具暴露稳定集（M93 monotonic 模式）：跨回合只增，保证工具 schema 字节稳定。
 *
 * 字段可变：`StepContextBuilder` 命中后整体替换数组（保留引用，不重建对象）。
 */
export interface ToolPlanState {
  /** 已对模型可见的工具名（有序）。 */
  orderedVisible: string[];
}
