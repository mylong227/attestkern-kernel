
/** 规划结果。 */
export interface ToolExposurePlan {
  /** 这一步直载给模型的工具名（按输入顺序）。 */
  readonly visible: readonly string[];
  /** 被降为延迟加载的工具名（可经 `tool_search` 找回）。 */
  readonly deferred: readonly string[];
  /** 命中的类别 id（空数组 ⇒ fail-safe 全放行）。 */
  readonly matchedCategories: readonly string[];
  /** 人类可读的判定理由（可观测 / 审计用）。 */
  readonly reason: string;
}
