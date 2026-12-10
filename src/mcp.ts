/**
 * MCP 服务端子路径（`@omniharness/kernel/mcp`，M6.2 通电；M9 接线审计补齐 MRTR 输入回路）。
 *
 * 2026-07-28 无状态服务端（MRTR / subscriptions/listen / server/discover）的
 * HTTP 装配面与 stdio serve runner。协议实现本体经 `dist/protocols/mcp/*` 子路径；
 * 本文件是**组合根装配面**（从运行时抽取工具面/门禁构造可 listen 的服务器）。
 *
 * MRTR（`input_required`）此前只有实现对内件、装配器不暴露注入点，于是公开面里的
 * 服务端**永远不会**发出 `input_required`——「声明了 MRTR 但没接线」的典型。M9 起：
 *  - `McpHttpAssemblyOptions.inputRequired` 可注入 live handler；
 *  - 三个 handler（`ask_user` / 审批 / 组合器）经本子路径导出，宿主可自行装配；
 *  - 端到端判据见 `tests/contract/mcpMrtrWiring.test.ts`（真实 HTTP 往返）。
 *
 * M10 起另有**客户端方向**的装配面：`McpServersBridge.startFromRuntime(runtime)` 读 `config.mcpServers`，
 * 用 SDK 连接器（stdio / 远端 + auth）连接并把远端工具注册进运行时工具面。
 */
export { McpHttpAssembly } from './kernel/adapters/mcp/mcpHttpAssembly.ts';
export type { McpHttpAssemblyOptions } from './kernel/adapters/mcp/mcpHttpAssembly.ts';
export { McpServeRunner } from './kernel/adapters/mcp/mcpServeRunner.ts';
export type {
  McpServeDeps,
  McpServeOptions,
  McpServeResult,
} from './kernel/adapters/mcp/mcpServeRunner.ts';
export { McpAskUserInputHandler } from './protocols/mcp/mcpAskUserInputHandler.ts';
export type { McpAskUserInputHandlerOptions } from './protocols/mcp/mcpAskUserInputHandler.ts';
export { McpApprovalInputHandler } from './protocols/mcp/mcpApprovalInputHandler.ts';
export type { McpApprovalInputHandlerOptions } from './protocols/mcp/mcpApprovalInputHandler.ts';
export { McpCompositeInputHandler } from './protocols/mcp/mcpCompositeInputHandler.ts';
export type {
  McpInputRequiredContext,
  McpInputRequiredDecision,
  McpInputRequiredPort,
} from './contracts/ports/mcp/mcpInputRequiredPort.ts';
export { SdkPreferredMcpConnector } from './kernel/adapters/mcp/sdkPreferredMcpConnector.ts';
export type { SdkPreferredMcpConnectorDeps } from './kernel/adapters/mcp/sdkPreferredMcpConnector.ts';
export { McpServersBridge } from './kernel/adapters/mcp/mcpServersBridge.ts';
export type {
  McpServersBridgeOptions,
  McpServersBridgeReport,
} from './kernel/adapters/mcp/mcpServersBridge.ts';
export type { McpServerConfig } from './contracts/ports/mcp/mcpServerConfig.ts';
// 2026-11-07 审计 P1-47：契约测试此前深路径导入该端口；公开子路径应覆盖它，
// 让「只经公开入口」的纪律可执行（伴随机检见 tests/unit/contractTestImports.test.ts）。
export type { McpClientPort } from './contracts/ports/mcp/mcpClientPort.ts';
export type { McpSkillDescriptor } from './contracts/ports/mcp/mcpProtocolTypes.ts';
export type { McpConnectorPort, McpConnectionHandle } from './contracts/ports/mcp/mcpConnectorPort.ts';
export type {
  McpCtaPort,
  McpCtaRequest,
  McpCtaVerdict,
} from './contracts/ports/mcp/mcpCtaPort.ts';
export type {
  McpTaskCreateRequest,
  McpTaskPort,
  McpTaskRecord,
  McpTaskStatus,
} from './contracts/ports/mcp/mcpTaskPort.ts';
export type { McpBridgeResult } from './protocols/mcp/mcpGateway.ts';
// R4'：Tasks 驱动循环与 MRTR↔R1 桥（客户端方向；宿主 resume 语义见 contracts/ports/runtime/agent.ts）。
export { McpTaskLoop } from './protocols/mcp/mcpTaskLoop.ts';
export type { McpTaskLoopOptions } from './protocols/mcp/mcpTaskLoop.ts';
export { McpMrtrResumeBridge } from './protocols/mcp/mcpMrtrResumeBridge.ts';
export { McpProtocol } from './protocols/mcp/mcpProtocol.ts';
export { McpProtocolNegotiator } from './protocols/mcp/mcpProtocolNegotiator.ts';
export { McpRequestContext } from './protocols/mcp/mcpRequestContext.ts';
export { McpStatelessRequestMeta } from './protocols/mcp/mcpStatelessRequestMeta.ts';
export type { McpStatelessMetaOptions } from './protocols/mcp/mcpStatelessRequestMeta/mcpStatelessMetaOptions.ts';
