
/** MCP server 连接描述（stdio 形态；本端记录但不连接）。 */
export interface AcpMcpServer {
  /** 名称。 */
  readonly name: string;
  /** 可执行文件（绝对路径）。 */
  readonly command: string;
  /** 命令行参数。 */
  readonly args?: readonly string[];
  /** 环境变量。 */
  readonly env?: readonly { readonly name: string; readonly value: string }[];
}
