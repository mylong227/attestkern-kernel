
import type { McpInputRequest } from "./mcpInputHandler/mcpInputRequest.ts";
export type { McpInputRequest } from "./mcpInputHandler/mcpInputRequest.ts";
export type { McpInputResponse } from "./mcpInputHandler/mcpInputResponse.ts";

import type { McpInputResponse } from "./mcpInputHandler/mcpInputResponse.ts";

/** 输入回路端口。 */
export interface McpInputHandler {
  /**
   * 回答一组输入请求。
   * @param requests 请求列表（非空）。
   * @returns 回答列表；缺失的请求由客户端视为未回答并 fail-closed。
   */
  resolve(requests: readonly McpInputRequest[], context?: { readonly requestState?: string | undefined }): Promise<readonly McpInputResponse[]>;
}
