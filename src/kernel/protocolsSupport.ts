export { KernelEnv, ENV, type EnvName } from './config/kernelEnv.ts';
export { ConfigSections } from './config/configSections.ts';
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
 * - **只导出 protocols 实际消费的符号**（现 30 个 = 24 值 + 6 类型）——每新增一个导出都在
 *   扩大协议层对内核的感知面，须在 `docs/BOUNDARY.md` 记账；
 *   阶段 3.4-b 为 MCP 桥物理归位 protocols 新增 5 个出口（ConfigSections / CtaRequestContext /
 *   AppendOnlyEventLog / SessionRecorder / AuditRecorder），3.4-c 再逐项端口化收口；
 * - 应用层不得使用本文件（`src/index.ts` 才是应用唯一入口）。
 *
 * 协议桥符号（`Agent` / `subagentRuntimeFactory` / `SubagentPorts` / `FilteredToolPort` /
 * `MUTATING_TOOLS` / `RegistryToolPort`）已于 2026-11-03 移出：协议层改认 contracts 端口
 * （`AgentPort` / `ToolRegistryPort`）。A2A 桥（`a2aBridge.ts`）随 A2A 协议树一并删除（2026-11-04，
 * 盘点 §9：贴 v1.0 标签的 v0.3 线格式，删除待按 v1.0 重基）。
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
export { SecretRedactor } from './util/secretRedactor.ts';
export { ErrorMessage } from './util/errorMessage.ts';
export { Id } from './util/id.ts';
export { PendingRequests } from './util/concurrency/pendingRequests.ts';
export { ConcurrencyLimiter } from './util/concurrency/concurrencyLimiter.ts';
export { runtimeLimits } from './util/runtimeLimits.ts';
export { AttestHome } from './util/attestHome.ts';
export { SafePort } from './util/safePort.ts';
export { Canonical } from './context/canonical.ts';
export { ProcessTreeKiller } from './adapters/tool/shell/processTreeKiller.ts';

// ---- 安全 ----
export { SsrfGuard, type SsrfOptions } from './security/ssrfGuard.ts';
export { ServerAuthGuard } from './security/serverAuthGuard.ts';
export { CtaRequestContext } from './security/ctaRequestContext.ts';

// ---- 传输 ----
export { LineTransport, type Transport } from './transport/lineTransport.ts';
export { WsConnection } from './transport/wsConnection/wsConnection.ts';

export { WorkflowStepResults } from './autonomy/workflowStepResults.ts';

// ---- 取消分类（M49 取消语义单一真源；AG-UI/ACP 收尾分类共用） ----
export { CancellationClassifier } from './util/cancellationClassifier.ts';
export { PendingRequestFactory } from './core/pendingRequestFactory.ts';
export { StepCancellation } from './core/loop/stepCancellation.ts';
export { AgentResumeGate } from './core/agent/agentResumeGate.ts';
export { ApprovalSuspendedError } from './core/approvalSuspendedError.ts';
export { Shape } from './util/shapeGuard/shape.ts';
export { Jcs } from './receipts/jcs.ts';
export { builtinDefaults } from './util/builtinDefaults.ts';
export { CancelledError } from './core/loop/cancelledError.ts';

// ---- 阶段 3.4-b：MCP 桥会话/审计观察者（组合根装配用，3.4-c 端口化收口） ----
export { AppendOnlyEventLog } from './core/appendOnlyEventLog.ts';
export { SessionRecorder } from './core/sessionRecorder.ts';
export { AuditRecorder } from './receipts/auditRecorder.ts';
