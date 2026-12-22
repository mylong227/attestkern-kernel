/**
 * MCP OAuth 授权码 + PKCE 回环流程（2026-10-22，P0-3 第四片）。
 *
 * 只监听 `127.0.0.1` 随机端口；打印授权 URL 由调用方决定（CLI 打印/打开浏览器），
 * 回调校验 state、换令牌、写 `McpAuthTokenStore`。不自动打开浏览器（无隐藏副作用）。
 */
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { McpAuthFlowOptions } from "./mcpAuthFlow/mcpAuthFlowOptions.ts";
import type { McpStoredToken } from './mcpAuthTokenStore.ts';
import { mcpAuthorization } from './mcpAuthorization.ts';
export type { McpAuthFlowOptions } from "./mcpAuthFlow/mcpAuthFlowOptions.ts";

/**
 * 授权码 + PKCE 回环流程。
 */
export class McpAuthFlow {
  /**
   * 跑完一次授权，返回并持久化令牌。
   * @param options 端点/客户端/资源/回调。
   * @param host 宿主能力门面（阶段3步骤3.4-c3-g）：端口分配 / 归属目录 / 环境经此注入。
   * @returns 令牌。
   */
  public static async run(options: McpAuthFlowOptions, host: HostFacade): Promise<McpStoredToken> {
    return mcpAuthorization.run(options, host);
  }
}
