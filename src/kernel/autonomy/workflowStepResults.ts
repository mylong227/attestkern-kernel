import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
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
  /**
   * 成功结果。
   * @param step 步骤。
   * @param outcome 子代理结果。
   * @param startedAt 开始时刻（毫秒）。
   * @param onUpdate 节点状态回调。
   * @returns 成功结果。
   */
  public static done(
    step: WorkflowStep,
    outcome: AgentResult,
    startedAt: number,
    onUpdate?: ((update: WorkflowNodeUpdate) => void) | undefined,
  ): WorkflowStepResult {
    const durationMs = Date.now() - startedAt;
    onUpdate?.({ id: step.id, status: 'done', steps: outcome.steps, durationMs });
    // 2026-12-12 CR3：`status:'done'` 只表示「这一步跑到了终态」，不等于「做完了」。
    // 截断/熔断/验证失败/未验证的步骤必须 `ok:false`——契约（agentResult.ts）禁止把
    // 未完成当作成功上报父级；旧实现固定 ok:true，导致 run 判定 ok、隔离改动集被提交回主工作区。
    const incomplete = WorkflowStepResults.isIncomplete(outcome);
    return {
      id: step.id,
      ok: !incomplete,
      status: 'done',
      output: outcome.finalText,
      steps: outcome.steps,
      durationMs,
      // 「步数耗尽」不等于「任务完成」：如实透传，供渲染层与下游注入处标注。
      truncated: outcome.truncated === true ? true : undefined,
      aborted: outcome.aborted === true ? true : undefined,
      // 2026-11-08 审计 P2：验证状态必须如实透传——`failed` / `unverified` 都不是「已完成」。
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

  /**
   * 结果是否「没做完」：截断 / 失控熔断 / 验证失败 / 未验证。
   *
   * 单一真源：`done()`（新跑）、`replayDone()`（续跑复用）与 `WorkflowRunner` 的
   * `ok` 判定都读这里，避免「结果构造说未完成、汇总处说成功」的口径分裂。
   * @param out 只带未完成维度的结果片段（新跑可直接传子代理结果，字段同名）。
   * @returns 任一维度命中即 true。
   */
  public static isIncomplete(
    out: Pick<WorkflowStepResult, 'truncated' | 'aborted' | 'verificationState'>,
  ): boolean {
    return out.truncated === true
      || out.aborted === true
      || out.verificationState === 'failed'
      || out.verificationState === 'unverified';
  }

  /**
   * 续跑复用：旧终态里「真的做完」的步骤投影成本次结果；不可复用（未完成/非 done）返回 undefined。
   *
   * 为什么收在这里：复用判据与结果构造必须同源——否则 `isIncomplete` 加一个维度，
   * `replayDone` 就会漏改（2026-12-12 CR3 的 truncated/aborted 正是这么漏掉的）。
   * @param replay 回放状态。
   * @param id 步骤 id。
   * @returns 复用的结果；该步未完成时 undefined（由调用方重跑）。
   */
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
    return {
      id,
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
  public static incompletenessPrefixOf(out: WorkflowStepResult): string {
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
