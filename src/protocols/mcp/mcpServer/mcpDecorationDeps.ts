import type { McpServerInfo } from "../../../contracts/ports/mcp/mcpProtocolTypes.ts";
import { McpCachePolicy } from "../mcpCachePolicy.ts";

/** 结果装饰依赖（缓存策略 / 服务端信息 / trace 传播开关）。 */
export interface McpDecorationDeps {
  /** 可缓存结果策略。 */
  readonly cache: McpCachePolicy;
  /** 对外上报的服务端信息。 */
  readonly serverInfo: McpServerInfo;
  /** 是否回传 trace 上下文。 */
  readonly tracePropagation: boolean;
}
