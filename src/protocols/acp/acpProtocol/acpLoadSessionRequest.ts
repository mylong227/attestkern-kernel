import type { AcpMcpServer } from "./acpMcpServer.ts";

/** session/load 请求。 */
export interface AcpLoadSessionRequest {
  /** 要加载的会话 id。 */
  readonly sessionId: string;
  /** 工作目录（必须是绝对路径）。 */
  readonly cwd: string;
  /** 会话要连接的 MCP server 列表。 */
  readonly mcpServers?: readonly AcpMcpServer[];
  /** 额外工作区根。 */
  readonly additionalDirectories?: readonly string[];
}
