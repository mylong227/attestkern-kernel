/**
 * MCP 服务端子路径（`@omniharness/kernel/mcp`，M6.2 通电）。
 *
 * 2026-07-28 无状态服务端（MRTR / subscriptions/listen / server/discover）的
 * HTTP 装配面与 stdio serve runner。协议实现本体经 `dist/protocols/mcp/*` 子路径；
 * 本文件是**组合根装配面**（从运行时抽取工具面/门禁构造可 listen 的服务器）。
 */
export { McpHttpAssembly } from './kernel/adapters/mcp/mcpHttpAssembly.ts';
export type { McpHttpAssemblyOptions } from './kernel/adapters/mcp/mcpHttpAssembly.ts';
export { McpServeRunner } from './kernel/adapters/mcp/mcpServeRunner.ts';
export type {
  McpServeDeps,
  McpServeOptions,
  McpServeResult,
} from './kernel/adapters/mcp/mcpServeRunner.ts';
