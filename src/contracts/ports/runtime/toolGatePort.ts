import type { ToolCall } from '../tool/tool/toolCall.ts';
import type { ToolResult } from '../tool/tool/toolResult.ts';
import type { ToolApprovalEvent } from "./toolGatePort/toolApprovalEvent.ts";
export type { ToolApprovalEvent } from "./toolGatePort/toolApprovalEvent.ts";

/**
 * @beta
 * 工具门禁端口：审批 + 沙箱 + 计划态三道门禁统一裁决（fail-closed，任意拒绝即拦截）。
 *
 * 由 `core/toolGate.ts` 的 `ToolGate` 实现；MCP 服务端、组合根、子代理运行时等仅依赖本端口契约，
 * 不再反向依赖 core 层，从而解除 `ports→core` 的 `[3.5]` 禁边。
 */
export interface ToolGatePort {
  /**
   * 生效的**审批等待上限**（毫秒；`<=0` 表示不按时间拒绝，只等裁决）。
   *
   * 为什么要暴露在端口上（2026-12-12 CR5 R4/p11-4）：门禁侧的超时来自
   * `ToolGateOptions.approvalTimeoutMs`，而 CapFlow 确认门是**另一条**等待路径
   * （`StepToolCapflow.confirmCapflow`）。两处各自持有默认值就会漂移——嵌入方把门禁
   * 配成 30s 或 0（关闭超时）时，确认门仍按硬编码的 5 分钟等待。把生效值放在端口上，
   * 确认门读**同一份**配置（单一来源），第三方实现不声明时由消费方回落到库级默认。
   */
  readonly approvalTimeoutMs?: number | undefined;
  /** 在审批、排队和异步钩子之后复核组织策略有效性。 */
  assertCurrent?(): void;
  /**
   * 门禁检查：通过返回 undefined，否则返回带具体原因的拒绝结果。
   * @param call 待裁决的工具调用（名称 + 入参）。
   * @param sessionId 发起调用的会话 ID（审批/升级审批需要）。
   * @param signal 可选取消信号：会话取消必须能打断审批/升级等待（实现可忽略）。
   * @returns 拒绝时为带原因的失败 ToolResult；放行时为 undefined。
   */
  gate(call: ToolCall, sessionId: string, signal?: AbortSignal): Promise<ToolResult | undefined>;
  /**
   * 可选：注册**按会话**的审批观测器（AAT approval 记录生产者；实现可忽略）。
   *
   * 门禁实例在同一 runtime 内被所有会话共享，观测面必须按 sessionId 分桶——否则并发会话
   * 会互相污染审计链（2026-11-11 审计 P1）。
   * @param sessionId 会话 id（事件只投递给该会话的观察者）。
   * @param observer 观测回调。
   * @returns 幂等反注册函数（回合收尾必须调用）。
   */
  setApprovalObserver?(
    sessionId: string,
    observer: (event: ToolApprovalEvent) => void,
  ): () => void;
}
