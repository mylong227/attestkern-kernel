import type { McpInputRequests } from "./mcpInputRequests.ts";

/**
 * @beta
 * MRTR 中间结果（`resultType:"input_required"`）。
 */
export interface McpInputRequiredResult {
  readonly resultType: 'input_required';
  /** 需要客户端补充的输入请求（与 `requestState` 至少给一个）。 */
  readonly inputRequests?: McpInputRequests;
  /** 服务端不透明状态（客户端必须原样回传，不得解析）。 */
  readonly requestState?: string;
}
