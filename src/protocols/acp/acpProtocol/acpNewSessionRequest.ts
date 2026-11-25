import type { AcpMcpServer } from "./acpMcpServer.ts";

/** session/new 请求。 */
export interface AcpNewSessionRequest {
  /** 工作目录（必须是绝对路径）。 */
  readonly cwd: string;
  /** 会话要连接的 MCP server 列表。 */
  readonly mcpServers?: readonly AcpMcpServer[];
  /** 额外工作区根（本端能力未声明，接受但忽略）。 */
  readonly additionalDirectories?: readonly string[];
}
