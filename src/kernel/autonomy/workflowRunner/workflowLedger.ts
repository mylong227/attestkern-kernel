import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
import type { WorkflowStep } from '../../../contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowStepStatus } from '../../../contracts/ports/autonomy/workflowStepStatus.ts';
import type { WorkflowRunReplay } from '../workflowRunLog.ts';
import { WorkflowLayerPolicy } from '../workflowLayerPolicy.ts';
import { WorkflowStepResults } from '../workflowStepResults.ts';
import { WorkflowEvidence } from '../workflowRunLog/workflowEvidence.ts';
import { WorkflowStepStatuses } from '../workflowStepStatuses.ts';
import type { WorkflowStepResult } from '../workflowTypes/workflowStepResult.ts';
import type { GraphNodeUpdate } from './graphNodeUpdate.ts';
import type { RunContext } from './runContext.ts';

/** 工作流步骤终态、黑板与运行日志的记账协作者。 */
export class WorkflowLedger {
  public constructor(
    private readonly onNodeUpdate: ((update: GraphNodeUpdate) => void) | undefined,
  ) {}

  /** 按最后完成顺序复用。依赖尚未被复用，说明它失效或在下游之后重算过。 */
  public replayDone(
    replay: WorkflowRunReplay | undefined,
    byId: ReadonlyMap<string, WorkflowStep>,
    statuses: Map<string, WorkflowStepStatus>,
    blackboard: Record<string, string>,
    results: WorkflowStepResult[],
    resumed: string[],
  ): void {
    if (replay === undefined) {
      return;
    }
    for (const id of replay.statuses.keys()) {
      const step = byId.get(id);
      if (!step || step.dependsOn?.some((dep) => !statuses.has(dep))) {
        if (step && WorkflowLayerPolicy.mayWrite(step) && replay.statuses.get(id) === 'done'
          && step.dependsOn?.some((dep) => !replay.statuses.has(dep))) {
          throw new AttestError(ErrorCode.CONFLICT, `步骤 ${id} 的输入已失效，请核对先前写入后重新安排执行`);
        }
        continue;
      }
      // 写入步骤的历史证明不能代替当前版本，留给执行器按幂等键核对。
      if (WorkflowLayerPolicy.mayWrite(step)) continue;
      const result = WorkflowStepResults.reused(replay, id);
      if (result === undefined) {
        continue;
      }
      statuses.set(id, 'done');
      resumed.push(id);
      const injected = WorkflowStepResults.blackboardValueOf(result);
      if (injected !== undefined) {
        blackboard[id] = injected;
      }
      results.push(result);
      this.onNodeUpdate?.({ id, status: 'done', steps: 0, durationMs: 0 });
    }
  }

  /**
   * 记账「本轮未执行」的步骤（blocked / skipped / cancelled）：写终态、写日志、发节点事件。
   *
   * @param records 待记账项（保序）。
   * @param statuses 终态表（就地写入）。
   * @param results 结果数组（就地追加）。
   * @param context 调度上下文。
   * @returns 无返回值。
   */
  public recordSettled(
    records: readonly {
      readonly id: string;
      readonly status: WorkflowStepStatus;
      readonly error: string;
    }[],
    statuses: Map<string, WorkflowStepStatus>,
    results: WorkflowStepResult[],
    context: RunContext,
  ): void {
    for (const record of records) {
      if (statuses.has(record.id)) {
        continue;
      }
      statuses.set(record.id, record.status);
      this.inheritState(record.id, context.steps?.get(record.id)?.dependsOn, context);
      results.push({
        id: record.id,
        // 2026-12-12 CR5：与 `WorkflowStepStatuses` 同一口径——设计内跳过（`skipped`）算成功。
        // 旧实现只认 `done`，与 `countsAsSuccess` 及 `WorkflowStepResult.ok` 的注释相反。
        ok: WorkflowStepStatuses.countsAsSuccess(record.status),
        status: record.status,
        error: record.error,
        steps: 0,
        durationMs: 0,
      });
      this.onNodeUpdate?.({
        id: record.id,
        status: record.status === 'skipped' ? 'skipped' : 'failed',
        error: record.error,
        durationMs: 0,
      });
      context.log?.appendStepEnd(context.runId, {
        id: record.id,
        status: record.status,
        attempt: (context.attemptBase.get(record.id) ?? 0) + 1,
        error: record.error,
        steps: 0,
        durationMs: 0,
      });
    }
  }


  /** 跳过的条件节点同样依赖上游，不能把未确认的输入变成已确认。 */
  public inheritState(id: string, deps: readonly string[] | undefined, context: RunContext): void {
    for (const set of [context.partial, context.waiting]) {
      if (deps?.some((dep) => set.has(dep))) set.add(id);
    }
  }


  /** 写入终态、下游输入和恢复记录。 */
  public recordExecuted(
    out: WorkflowStepResult,
    statuses: Map<string, WorkflowStepStatus>,
    blackboard: Record<string, string>,
    results: WorkflowStepResult[],
    context: RunContext,
  ): void {
    statuses.set(out.id, out.status);
    results.push(out);
    if (out.recovery) context.waiting.add(out.id);
    if (out.status === 'done' && !out.ok) context.partial.add(out.id);
    const blackboardValue = WorkflowStepResults.blackboardValueOf(out);
    if (blackboardValue !== undefined) {
      blackboard[out.id] = blackboardValue;
    }
    const evidence = context.log ? WorkflowEvidence.of(out) : undefined;
    const artifact = context.artifacts.get(out.id);
    context.log?.appendStepEnd(context.runId, {
      id: out.id,
      ...(artifact ? { artifact } : {}),
      ...(evidence ? { evidence } : {}),
      status: out.status,
      attempt: (context.attemptBase.get(out.id) ?? 0) + 1,
      ...(out.output !== undefined ? { output: out.output } : {}),
      ...(out.error !== undefined ? { error: out.error } : {}),
      steps: out.steps,
      durationMs: out.durationMs,
      ...(out.recovery ? { recovery: out.recovery } : {}),
      ...(out.truncated === true ? { truncated: true } : {}),
      ...(out.aborted === true ? { aborted: true } : {}),
      ...(out.verificationState === undefined ? {} : { verificationState: out.verificationState }),
    });
  }

}
