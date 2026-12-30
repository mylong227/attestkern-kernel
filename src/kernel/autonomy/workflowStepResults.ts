import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import { WorkflowCompletion } from '../../foundation/workflowCompletion.ts';
import { HarnessTexts } from '../core/api/messages.ts';
import type { WorkflowRunReplay } from "./workflowRunLog/workflowRunReplay.ts";
import type { WorkflowNodeUpdate } from "./workflowStepResults/workflowNodeUpdate.ts";
import type { WorkflowStep } from '../../contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowStepResult } from './workflowTypes/workflowStepResult.ts';
export type { WorkflowNodeUpdate } from "./workflowStepResults/workflowNodeUpdate.ts";

/**
 * 工作流步骤结果构造（2026-10-29，A5：从 `WorkflowRunner` 抽出，压体量阈值）。
 *
 * 只负责「结果对象 + 节点状态广播」，不碰调度/取消。
 */
export class WorkflowStepResults {
  /** 未保存的挂起现场不可承诺能够恢复（判定口径归 foundation 唯一来源）。 */
  public static recoveryReason(out: Pick<AgentResult, 'interrupted' | 'persisted' | 'pendingRequests'>): string | undefined {
    return WorkflowCompletion.recoveryReason(out) ?? WorkflowCompletion.reasons(out)
      .find(entry => entry.reason === 'persistence-unknown' || entry.reason === 'suspended')?.reason;
  }

  /** 只有确定的执行失败、拒绝或停止才允许撤销写入。证据不足时保留现场。 */
  public static canRollback(out: WorkflowStepResult): boolean {
    return out.status === 'failed' && !out.recovery && WorkflowCompletion.reasons(out).some(entry =>
      entry.code === 20 || entry.code === 30 || entry.reason === 'stopped');
  }

  public static done(
    step: WorkflowStep,
    outcome: AgentResult,
    startedAt: number,
    onUpdate?: ((update: WorkflowNodeUpdate) => void) | undefined,
  ): WorkflowStepResult {
    const durationMs = Date.now() - startedAt;
    const recovery = this.recoveryReason(outcome);
    const reasons = WorkflowCompletion.reasons(outcome);
    const blocked = reasons.find(entry => entry.reason !== 'unverified' && entry.reason !== 'truncated');
    const error = recovery ?? (outcome.aborted ? '步骤已中止' : blocked?.reason);
    const status = error ? 'failed' : 'done';
    onUpdate?.({ id: step.id, status, steps: outcome.steps, durationMs, ...(error ? { error } : {}) });
    return {
      id: step.id, status, ok: reasons.length === 0,
      ...(outcome.persisted === undefined ? {} : { persisted: outcome.persisted }),
      ...(error ? { error } : {}),
      ...(recovery ? { recovery: { sessionId: outcome.sessionId, interrupted: outcome.interrupted, persisted: outcome.persisted } } : {}),
      output: outcome.finalText,
      steps: outcome.steps,
      durationMs,
      // 「步数耗尽」不等于「任务完成」：如实透传，供渲染层与下游注入处标注。
      truncated: outcome.truncated === true ? true : undefined,
      aborted: outcome.aborted === true ? true : undefined,
      // 2026-11-08 审计 P2：验证状态必须如实透传——`failed` / `unverified` 都不是「已完成」。
      ...(outcome.verification === undefined ? {} : { verification: outcome.verification }),
      ...(outcome.review === undefined ? {} : { review: outcome.review }),
      ...(outcome.verificationState === undefined
        ? {}
        : { verificationState: outcome.verificationState }),
      // 派生成本：步骤真实烧掉的 token 如实透传，工作流层聚合后回灌父回合账本。
      ...(outcome.usageTokens === undefined ? {} : { usageTokens: outcome.usageTokens }),
    };
  }

  /**
   * 失败结果。
   * @param step 步骤。
   * @param error 失败原因。
   * @param startedAt 开始时刻（毫秒）。
   * @param onUpdate 节点状态回调。
   * @returns 失败结果。
   */
  public static failed(
    step: WorkflowStep,
    error: string,
    startedAt: number,
    onUpdate?: ((update: WorkflowNodeUpdate) => void) | undefined,
  ): WorkflowStepResult {
    const durationMs = Date.now() - startedAt;
    onUpdate?.({ id: step.id, status: 'failed', error, durationMs });
    return { id: step.id, ok: false, status: 'failed', error, steps: 0, durationMs };
  }

  /** 回合、协议与工作流统一判定是否可作为完成结果（判定口径归 foundation 唯一来源）。 */
  public static isIncomplete(
    out: Pick<AgentResult, 'truncated' | 'aborted' | 'verificationState' | 'interrupted' | 'persisted'>,
  ): boolean {
    return WorkflowCompletion.isIncomplete(out);
  }

  /** 只有已完成且未失效的节点才能复用。 */
  public static reused(replay: WorkflowRunReplay, id: string): WorkflowStepResult | undefined {
    if (replay.statuses.get(id) !== 'done') {
      return undefined;
    }
    const truncated = replay.truncated.has(id) ? true : undefined;
    const aborted = replay.aborted.has(id) ? true : undefined;
    const verificationState = replay.verification.get(id);
    if (WorkflowStepResults.isIncomplete({ truncated, aborted, verificationState })) {
      return undefined;
    }
    const output = replay.outputs.get(id);
    const historicalEvidence = replay.evidence?.get(id);
    if (historicalEvidence && (historicalEvidence.blocked !== false
      || ['failed', 'cancelled', 'stale'].includes(historicalEvidence.verification)
      || historicalEvidence.verificationReason === 'denied')) return undefined;
    return {
      id,
      ...(historicalEvidence ? { historicalEvidence } : {}),
      ok: true,
      status: 'done',
      ...(output !== undefined ? { output } : {}),
      steps: 0,
      durationMs: 0,
      ...(truncated === true ? { truncated } : {}),
      ...(aborted === true ? { aborted } : {}),
      ...(verificationState === undefined ? {} : { verificationState }),
    };
  }

  /**
   * 该结果注入下游黑板时应携带的值（含**未完成/未验证前缀**）；不该注入时为 undefined。
   *
   * 为什么收在这里：前缀判据原先是 `WorkflowRunner` 的私有方法，「哪些结果算完成」的口径
   * 必须与结果构造同源——否则加一个未完成维度就要在两处改（2026-11-08 审计 P2 的
   * `verificationState` 正是这么漏掉的）。本方法把所有「不可读作已确认事实」的维度
   * 统一映射成前缀：截断、失控熔断、验证失败、未验证。
   * @param out 该步执行结果。
   * @returns 带前缀的下游注入文本；非完成 / 无产出时为 undefined。
   */
  public static blackboardValueOf(out: WorkflowStepResult): string | undefined {
    if (out.status !== 'done' || out.output === undefined) {
      return undefined;
    }
    return WorkflowStepResults.incompletenessPrefixOf(out) + out.output;
  }

  /**
   * 未完成产出注入下游时的前缀标注（截断 / 熔断 / 验证失败 / 未验证的产出不可读作已确认事实）。
   * @param out 该步执行结果。
   * @returns 需要标注时返回带换行的前缀文本，已完成时返回空串。
   */
  public static incompletenessPrefixOf(out: Pick<WorkflowStepResult, 'truncated' | 'aborted' | 'verificationState'>): string {
    if (out.truncated === true) {
      return HarnessTexts.workflow('incompleteTruncated');
    }
    if (out.aborted === true) {
      return HarnessTexts.workflow('incompleteAborted');
    }
    if (out.verificationState === 'failed') {
      return HarnessTexts.workflow('incompleteVerifyFailed');
    }
    if (out.verificationState === 'unverified') {
      return HarnessTexts.workflow('incompleteUnverified');
    }
    return '';
  }
}
