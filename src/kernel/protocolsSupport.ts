/**
 * protocols 专用支撑面 —— **协议层取用内核能力的唯一合法边**。
 *
 * ## 为什么存在
 *
 * `protocols` 依赖内核的基础设施（JSON-RPC 编解码、日志、ID、并发原语、SSRF 守卫、
 * 行/WS 传输等），但依赖规则禁止协议层直插 `kernel/` 内部路径。本文件把这条边
 * 收敛为**一处可审计的出口**：协议层的 76 条散点 import 全部改走这里（2026-11-03），
 * `npm run boundary:check` 机检把守「protocols → kernel 只经本文件」。
 *
 * ## 纪律
 *
 * - **纯 re-export，零逻辑**：任何实现都不该住这里；
 * - **只导出 protocols 实际消费的符号**（现 27 个 = 20 值 + 7 类型）——每新增一个导出都在
 *   扩大协议层对内核的感知面，须在 `docs/BOUNDARY.md` 记账；
 * - 应用层不得使用本文件（`src/index.ts` 才是应用唯一入口）。
 *
 * ## 收窄方向
 *
 * `Agent` / `subagentRuntimeFactory` / `SubagentPorts` / `FilteredToolPort` /
 * `MUTATING_TOOLS` 仅被 `a2aTaskExecutor`（协议桥）消费：可经其既有的
 * `buildSubagent` / `runTask` 注入缝把生产默认挪到组合根侧，进一步归零协议层对
 * `core` / `subagent` 的感知（见 BOUNDARY「下一步」）。
 */

// ---- JSON-RPC（类型权威在 contracts/ports/server/，此处一并出值） ----
export { jsonRpc } from './rpc/jsonRpc.ts';
export type {
  RpcMessage,
  RpcNotification,
  RpcRequest,
  RpcResponse,
} from './rpc/jsonRpc.ts';

// ---- 基础设施 ----
export { log, Logger } from './util/logger.ts';
export { Id } from './util/id.ts';
export { PendingRequests } from './util/concurrency/pendingRequests.ts';
export { ConcurrencyLimiter } from './util/concurrency/concurrencyLimiter.ts';
export { LimitEnv } from './util/limitEnv.ts';
export { runtimeLimits } from './util/runtimeLimits.ts';
export { OmniHome } from './util/omniHome.ts';
export { Canonical } from './context/canonical.ts';

// ---- 安全 ----
export { SsrfGuard, type SsrfOptions } from './security/ssrfGuard.ts';
export { ServerAuthGuard } from './security/serverAuthGuard.ts';

// ---- 传输 ----
export { LineTransport, type Transport } from './transport/lineTransport.ts';
export { WsConnection } from './transport/wsConnection.ts';

// ---- 协议桥（仅 a2aTaskExecutor / agentAcpSession / mcpGateway / mcpStdioTransport 消费） ----
export { Agent } from './core/agent.ts';
export { FilteredToolPort } from './core/filteredToolPort.ts';
export { MUTATING_TOOLS } from './core/toolGate.ts';
export { subagentRuntimeFactory } from './subagent/subagentRuntimeFactory.ts';
export { SubagentPorts } from './subagent/subagentPorts.ts';
export type { RegistryToolPort } from './adapters/tool/registryToolPort.ts';
export { ProcessTreeKiller } from './adapters/tool/shell/processTreeKiller.ts';
