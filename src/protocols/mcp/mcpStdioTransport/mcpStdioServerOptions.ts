import type { McpServerConfig } from '../../../contracts/ports/mcp/mcpServerConfig.ts';

/** 连接器已排除远端配置并检查过启动命令。可选进程参数沿用服务器配置的类型。 */
export type McpStdioServerOptions =
  Required<Pick<McpServerConfig, 'command'>> & Pick<McpServerConfig, 'args' | 'env' | 'cwd'>;
