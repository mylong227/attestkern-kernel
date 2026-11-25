import type { McpTaskRecord } from "../mcpTaskPort.ts";
import type { McpContentBlock } from "./mcpContentBlock.ts";

/**
 * @beta
 * MCP 工具调用结果。
 */
export interface McpCallToolResult {
  readonly content: readonly McpContentBlock[];
  readonly isError: boolean;
  /**
   * **结构化输出**（`structuredContent`，G10/T3）：远端按 `outputSchema` 返回的机器可读结果。
   *
   * 此前被适配器**直接丢弃**（只看 `content`）。现在原样透出，由网关渲染进工具结果文本
   * （模型据此可读到结构化字段，而不必依赖远端是否同时给了文本块）。
   */
  readonly structuredContent?: unknown;
  /** MCP Tasks：异步任务句柄（`resultType:"task"` 时由客户端解析）。 */
  readonly task?: McpTaskRecord | undefined;
}
