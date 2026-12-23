import type { VerificationState } from '../../../contracts/ports/runtime/completionGate/verificationState.ts';
import type { PendingRequest } from '../../../contracts/ports/runtime/agent/pendingRequest.ts';
import type { TurnOutcome } from './turnOutcome.ts';
import type { HostLogger } from '../../../contracts/ports/host/hostLogger.ts';

/**
 * 回合收尾组装（P3 上帝类棘轮的拆出段）：`closeTurn` 的「diff 广播 → 记忆固化 →
 * TurnOutcome 组装」从 `TurnRunner` 拆成独立有状态类。
 *
 * 拆出理由（god:check 预算）：`stopReason` 透传批次让 TurnRunner 类体越过 701 行棘轮，
 * 而收尾语义（diff/固化/outcome 映射）本就是自洽的一件事——收在独立类里，
 * TurnRunner 只保留编排。
 *
 * **落盘不属于本类**（2026-12-12 CR P0）：收尾还会 append `turn_diff` / 记忆事件，
 * 而 write-behind 持久化器的 flush→dispose 必须覆盖这些事件。唯一权威收尾是
 * `AgentSessionRuntime.finish`（flush → hasUnsaved → dispose），在此提前 dispose 会让
 * 尾事件永不落盘并把成功回合误报成 `persisted:false`。
 */
export class TurnCloser {
  /** 回合 diff 广播（有差异才记）。 */
  private readonly emitTurnDiff: (sessionId: string) => void;
  /** 有界记忆固化（回合收尾自动触发）。 */
  private readonly consolidateMemory: () => Promise<void>;

  public constructor(input: {
    readonly emitTurnDiff: (sessionId: string) => void;
    readonly consolidateMemory: () => Promise<void>;
  }, private readonly diagnostics?: Pick<HostLogger, 'info'>) {
    this.emitTurnDiff = input.emitTurnDiff;
    this.consolidateMemory = input.consolidateMemory;
  }

  /**
   * 回合收尾（观测 → diff 广播 → 记忆蒸馏 → 组装结果）。
   *
   * 语义与原 `TurnRunner.closeTurn` 逐字保留（拆类不拆语义）：收尾集中一处，
   * 避免以后再加退出路径时漏带状态。**不碰持久化器**：见类注释。
   * @param summary 本回合的收尾事实（步数 / token 用量 / 是否熔断 / 是否未自然收敛 / 最终文本）。
   * @returns 回合结果（`truncated` = 未自然收敛：预算熔断 / 失控熔断 / 空转止损 / 显式步数上限任一）。
   */
  public async close(summary: {
    readonly steps: number;
    readonly usageTokens: number;
    readonly aborted: boolean;
    /** 是否未自然收敛（预算/失控/空转/步数上限任一）——见调用点与返回值处的口径注释。 */
    readonly truncated: boolean;
    /** 本回合的验证状态（G3-V2）；`unverified` 不得读成通过。 */
    readonly verificationState?: VerificationState | undefined;
    readonly finalText: string | undefined;
    /** 本回合会话 id（变更追踪按会话分区，收尾必须带同一 id）。 */
    readonly sessionId: string;
    /** R1：是否以挂起收尾（挂起回合不走 truncated/aborted 语义）。 */
    readonly interrupted?: boolean | undefined;
    /** R1：挂起项（interrupted:true 时非空）。 */
    readonly pendingRequests?: readonly PendingRequest[] | undefined;
    /** P3：结构化停止原因（评测回执与运维诊断的机读归因）。 */
    readonly stopReason?: string | undefined;
  }): Promise<TurnOutcome> {
    this.diagnostics?.info('turn.end', {
      steps: summary.steps,
      hasText: summary.finalText !== undefined,
      aborted: summary.aborted,
    });
    // 落盘由 AgentSessionRuntime.finish 统一收尾（含本回合之后 append 的 diff/记忆事件）。
    this.emitTurnDiff(summary.sessionId);
    // 有界固化完成后再由 finish 落盘，确保效果事件与本回合一起持久化。
    await this.consolidateMemory();
    return {
      steps: summary.steps,
      finalText: summary.finalText,
      usageTokens: summary.usageTokens,
      // 「未自然收敛」= 本回合不是由模型产出结论而结束的：显式步数上限、token/成本预算熔断、
      // LoopGuard 失控熔断、连续空转止损都算。调用方（子代理 / 工作流步骤）据此避免把
      // 「跑满预算」当成「做完了」（2026-09-26 审计 F10；2026-10-15 去掉步数上限后，
      // 这条判断不能再只看步数——否则被预算掐断的回合会被读成完成）。
      truncated: summary.truncated,
      aborted: summary.aborted,
      // G3-V2：验证状态如实上抛（`unverified` 不得被上层读成"验证通过"）。
      verificationState: summary.verificationState,
      // R1：挂起收尾如实上报（interrupted 与 truncated/aborted 互斥）。
      ...(summary.interrupted === true
        ? { interrupted: true, pendingRequests: summary.pendingRequests ?? [] }
        : {}),
      // P3 可观测性：结构化停止原因透出（评测回执归因 agent-stopped 不再解析文本）。
      ...(summary.stopReason === undefined ? {} : { stopReason: summary.stopReason }),
    };
  }
}
