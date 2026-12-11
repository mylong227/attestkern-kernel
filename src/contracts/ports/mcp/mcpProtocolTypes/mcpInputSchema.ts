
/**
 * MCP 协议词汇表（端口层单一来源）。
 *
 * 已从 `src/protocols/mcp/mcpProtocol.ts` 外迁到 ports/mcp（2026-10-02，客户端方向迁官方 SDK 的前置）：
 * 原文件退化为纯再导出桶，调用点零改动。外迁原因：MCP 客户端端口（{@link ./mcpClientPort.ts}）
 * 与连接器端口（{@link ./mcpConnectorPort.ts}）都要引用这些类型，而 ports 层不能反向依赖
 * src/mcp 实现——类型必须住在比二者都深的一层。
 *
 * 本文件只有**类型**（无 class、无第三方、无逻辑），符合端口纯度门禁。
 * 运行时协议常量（方法名 / 版本号）仍留在 `src/protocols/mcp/mcpProtocol.ts` 的 `McpProtocol` 类。
 */

/**
 * @beta
 * MCP 输入 schema（与 AttestKernel ToolParametersSchema 同构）。
 */
export interface McpInputSchema {
  readonly type: 'object';
  readonly properties: Record<string, unknown>;
  readonly required?: readonly string[];
}
