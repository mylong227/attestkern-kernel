import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';

/**
 * 每请求的**固定开销**（不随消息增删变化，但确实占用同一 token 预算）。
 *
 * 存在理由（2026-10-03 清偿 PROJECT_BOARD §3-3 的后半）：压缩阈值此前只拿「消息 content 之和」
 * 与预算比较，而真实请求体还包含两块**恒定占用**——
 *  - **工具 schema**：本轮可见工具的名称 + 描述 + JSON Schema 会随请求发出（默认档 30+ 工具实测
 *    可观；`tool_search` 暴露档也一样在请求体里）；
 *  - **repo-map 尾段**：`StepContextBuilder` 在**压缩之后**才把它追加到消息尾部，于是压缩那一刻
 *    完全看不到它（生产档约 1.5K token）。
 * 两者不入账 ⇒ 记账系统性偏低 ⇒ 长会话**越过真实窗口才触发压缩**，下一步直接把超窗请求发给上游
 * （fail-open 到 400）。把固定开销显式预留进同一预算，判据才与真实请求体同源。
 */
export interface RequestOverhead {
  /** Optional total request cap from the remaining turn budget. */
  readonly maxTokens?: number | undefined;
  /** 本轮可见的工具定义（schema 会随请求发出）。 */
  readonly tools?: readonly ToolDefinition[] | undefined;
  /** 组装后追加到请求尾部的固定文本（repo-map 动态段；压缩时尚未拼入）。 */
  readonly trailingText?: string | undefined;
}
