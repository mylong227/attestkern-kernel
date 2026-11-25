import type { McpInputRequests } from "../mcpProtocolTypes.ts";

/**
 * @beta
 * live handler 的裁决。
 *
 * - `allow`：无需输入，继续走门禁 + 执行；
 * - `deny`：fail-closed，直接作为 `isError` 工具结果返回；
 * - `respond`：不执行工具，直接把该输出作为工具结果（`ask_user` 回答型工具用）；
 * - `input_required`：返回 MRTR 中间结果，等客户端带回答重试。
 */
export type McpInputRequiredDecision =
  | { readonly kind: 'allow' }
  | { readonly kind: 'deny'; readonly message: string }
  | { readonly kind: 'respond'; readonly output: string; readonly isError?: boolean }
  | {
      readonly kind: 'input_required';
      /** 需要客户端补充的输入（键为服务端分配的稳定 id）。 */
      readonly inputRequests: McpInputRequests;
      /** 服务端不透明状态（会被 HMAC 密封后进行 `requestState`，不得放 secret）。 */
      readonly state?: Readonly<Record<string, unknown>> | undefined;
      /** 人类可读原因（只进日志/诊断，不直接进错误消息）。 */
      readonly reason?: string | undefined;
    };
