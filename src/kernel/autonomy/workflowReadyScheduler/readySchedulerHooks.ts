import type { WorkflowStepResult } from '../workflowTypes/workflowStepResult.ts';
import type { ReadyVerdict } from "./readyVerdict.ts";

/** 调度器钩子（由 WorkflowRunner 提供执行/记账）。 */
export interface ReadySchedulerHooks {
  readonly maxConcurrency: number;
  readonly priority: ReadonlyMap<string, number> | undefined;
  /** 父会话是否已取消。 */
  isCancelled(): boolean;
  /** 执行一个步骤。 */
  execute(id: string): Promise<WorkflowStepResult>;
  /** 记账未执行步骤。 */
  onSettled(records: ReadyVerdict['settled']): void;
  /** 记账已执行步骤。 */
  onExecuted(result: WorkflowStepResult): void;
  /** 裁决当前可判定步骤。 */
  classify(pending: ReadonlySet<string>): ReadyVerdict;
}
