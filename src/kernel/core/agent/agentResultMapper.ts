import type { AgentResult } from '../../../contracts/ports/runtime/agent/agentResult.ts';
import type { DelegationToken } from '../../../contracts/ports/runtime/delegation/delegationToken.ts';
import type { DelegationUsage } from '../../../contracts/ports/runtime/delegation/delegationUsage.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { TurnOutcome } from '../turnRunner.ts';

/**
 * Agent 结果面与派生预算的纯映射（R7 上帝类收口的延续）：
 * `TurnOutcome` → `AgentResult` 的透传规则（含 R1 挂起面）与会话令牌 → 委托预算的
 * 缺省派生，都是无依赖的纯函数段——留在 Agent 只推高类体行数，抽成静态类后
 * Agent 保留编排、映射规则住数据侧。
 */
export class AgentResultMapper {
  // 纯静态类：禁止实例化。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 由会话委托令牌派生默认预算（显式 `delegationUsage` 优先；这里只在缺省时兜底）。
   * @param delegation 会话令牌；未配置委托时为 undefined。
   * @returns 起始 used=0 的预算；无委托时 undefined。
   */
  public static delegationUsageOf(delegation: DelegationToken | undefined): DelegationUsage | undefined {
    if (delegation === undefined) return undefined;
    const maxCalls = delegation.authority.maxCalls;
    if (maxCalls === undefined) return { used: 0 };
    return { used: 0, maxCalls };
  }

  /**
   * 组装端口契约的任务结果（透传规则收口在此，Agent 构造点只传参）。
   *
   * 口径注意：`truncated`/`aborted` 专门透出（workflowStepResult 依赖它判「不许当完成」）；
   * 落盘结论 fail-soft 但必须在结果里可见；R1 挂起回合如实带 `interrupted + pendingRequests`。
   * @param sessionId 会话 ID。
   * @param outcome 回合结果。
   * @param events 本会话全部事件。
   * @param persistence 落盘结论（缺省成功）。
   * @returns 端口契约的任务结果。
   */
  public static resultOf(
    sessionId: string,
    outcome: TurnOutcome,
    events: readonly SessionEvent[],
    persistence: { readonly persisted: boolean; readonly error?: string } = { persisted: true },
  ): AgentResult {
    return {
      sessionId,
      finalText: outcome.finalText,
      steps: outcome.steps,
      events,
      truncated: outcome.truncated,
      aborted: outcome.aborted,
      // 2026-11-07 审计 P1-19：落盘是 fail-soft，但结果里必须能看见「本回合是否落盘成功」。
      persisted: persistence.persisted,
      ...(persistence.error === undefined ? {} : { persistenceError: persistence.error }),
      // G3-V2：验证状态如实透传（`unverified` 不得被上层读成"验证通过"）。
      verificationState: outcome.verificationState,
      ...(outcome.verification === undefined ? {} : { verification: outcome.verification }),
      ...(outcome.review === undefined ? {} : { review: outcome.review }),
      // 2026-10-28：子代 token 用量必须回传，否则父级看不到派生成本（audit A4）。
      usageTokens: outcome.usageTokens,
      // R1 一等 interrupt/resume：挂起收尾如实透传，宿主持久化 pendingRequests 并 resume 注入。
      ...(outcome.interrupted === true
        ? { interrupted: true, pendingRequests: outcome.pendingRequests ?? [] }
        : {}),
      // P3 可观测性：结构化停止原因透出（评测回执归因 agent-stopped 不再解析文本）。
      ...(outcome.stopReason === undefined ? {} : { stopReason: outcome.stopReason }),
    };
  }
}
