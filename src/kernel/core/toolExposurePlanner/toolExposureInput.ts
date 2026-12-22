import type { ToolCategory } from '../../util/toolExposureLexicon/toolCategory.ts';

/** 规划输入。 */
export interface ToolExposureInput {
  /** 本轮任务文本（用于判相关性）。空串 ⇒ 视为无信号 ⇒ 全部可见。 */
  readonly taskText: string;
  /** 全部已注册工具名。 */
  readonly tools: readonly string[];
  /**
   * 工具名 → **可检索文本**（描述 + 关键 schema 字段，T2/2026-10-03）。
   *
   * 有它时本规划器会跑一次 **BM25 检索**（"先检索再给模型"的规范处方），把检索命中的工具
   * **并入可见集**——这是**类别关键词命中**覆盖不到的那部分必需工具（例如任务问"审批"，
   * 而某工具描述里写着"审批"却没被登记进 `approval` 类别的 `tools` 列表）。
   * 缺省（undefined）⇒ 与旧行为逐位一致（只按类别 + 恒可见 + 未登记），向后兼容。
   */
  readonly toolTexts?: ReadonlyMap<string, string> | undefined;
  /**
   * BM25 检索保留名额（缺省 **8**；`0` = 关闭检索路）。
   *
   * 语义是"**并集**"而非"替换"：检索只增不减 ⇒ 不会因为检索漏召回而丢掉类别该给的工具。
   */
  readonly retrievalTopK?: number | undefined;
  /** 类别表；缺省用 {@link ToolExposurePlanner.defaultCategories}。 */
  readonly categories?: readonly ToolCategory[] | undefined;
  /** 恒可见工具名（找回 / 澄清 / 回读通道）；缺省用 {@link ToolExposurePlanner.DEFAULT_ALWAYS_VISIBLE}。 */
  readonly alwaysVisible?: readonly string[] | undefined;
}
