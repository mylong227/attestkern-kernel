export { KernelEnv } from './config/kernelEnv.ts';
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
 * - **只导出 protocols 实际消费的符号**（现 13 个 = 13 值 + 0 类型）——每新增一个导出都在
 *   扩大协议层对内核的感知面，须在 `docs/BOUNDARY.md` 记账；
 *   阶段 3.4-b 新增 5 个出口（ConfigSections / CtaRequestContext / AppendOnlyEventLog /
 *   SessionRecorder / AuditRecorder）；3.4-c1 归位 PendingRequests/StepCancellation，3.4-c2 删除
 *   3.4-a 已迁 foundation 的 9 类死导出（jsonRpc/Rpc 类型/Canonical/Shape/Jcs/ErrorMessage/
 *   SecretRedactor/CancellationClassifier/CancelledError），15 个测试改直连 foundation；
 *   3.4-c3-a 把 ApprovalSuspendedError 归 contracts 错误族、Transport 直连 contracts 端口、
 *   WorkflowStepResults 的两个纯判定抽到 foundation/WorkflowCompletion，支撑面再收 3 个符号；
 *   3.4-c3-b 把 ENV/EnvName/ConfigSections 及三个分区类型归 contracts 配置端口，支撑面再收 3 个符号；
 *   3.4-c3-c 把 MCP 会话/审计观察者的构造收进 McpToolObserverFactoryPort（组合根装配），支撑面再收 3 个符号；
 *   3.4-c3-d 把 A2A 默认配置读取移到组合根 A2aHost，协议层只认注入的 A2aServerDefaults，支撑面再收 1 个符号；
 *   3.4-c3-e 把 CtaRequestContext 改造为 McpCtaContextPort 端口（AsyncLocalStorage 实现在 kernel/composition、
 *   组合根装配注入，协议层只认端口），支撑面再收 1 个符号；
 *   WsConnection 无 protocols 消费但维系 WS 传输的 index 可达闭包，保留至阶段5；剩余出口继续端口化收口；
 * - 应用层不得使用本文件（`src/index.ts` 才是应用唯一入口）。
 *
 * 协议桥符号（`Agent` / `subagentRuntimeFactory` / `SubagentPorts` / `FilteredToolPort` /
 * `MUTATING_TOOLS` / `RegistryToolPort`）已于 2026-11-03 移出：协议层改认 contracts 端口
 * （`AgentPort` / `ToolRegistryPort`）。A2A 桥（`a2aBridge.ts`）随 A2A 协议树一并删除（2026-11-04，
 * 盘点 §9：贴 v1.0 标签的 v0.3 线格式，删除待按 v1.0 重基）。
 */

// ---- 基础设施 ----
export { log, Logger } from './util/logger.ts';
export { Id } from './util/id.ts';
export { runtimeLimits } from './util/runtimeLimits.ts';
export { AttestHome } from './util/attestHome.ts';
export { SafePort } from './util/safePort.ts';
export { ProcessTreeKiller } from './adapters/tool/shell/processTreeKiller.ts';

// ---- 安全 ----
export { ServerAuthGuard } from './security/serverAuthGuard.ts';

// ---- 传输 ----
export { LineTransport } from './transport/lineTransport.ts';
// WsConnection 无 protocols 消费，但导出维系 WS 传输实现的 index 可达闭包；保留至阶段5公开面收口。
export { WsConnection } from './transport/wsConnection/wsConnection.ts';

// ---- 取消分类（M49 取消语义单一真源；AG-UI/ACP 收尾分类共用） ----
export { PendingRequestFactory } from './core/pendingRequestFactory.ts';
export { AgentResumeGate } from './core/agent/agentResumeGate.ts';

// ---- 阶段 3.4-c3-c：MCP 会话/审计观察者已端口化收口 ----
// AppendOnlyEventLog/SessionRecorder/AuditRecorder 的构造已随 observer 实现移入 kernel/composition，
// 经 McpToolObserverFactoryPort 注入；protocols 侧只认端口，不再从支撑面取这三个实现。
