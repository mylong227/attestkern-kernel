import { WorkflowRunLog } from "../workflowRunLog.ts";
import type { WorkflowStepBinding } from '../../../contracts/ports/autonomy/workflowStepBinding.ts';

/** 调度上下文（本次运行的持久化与尝试计数，供各步骤记录用）。 */
export interface RunContext {
  readonly partial: Set<string>;
  readonly waiting: Set<string>;
  readonly replay?: import('../workflowRunLog.ts').WorkflowRunReplay | undefined;
  readonly steps?: ReadonlyMap<string, import('../../../contracts/ports/autonomy/workflowStep.ts').WorkflowStep>;
  readonly bindings: Map<string, WorkflowStepBinding>;
  /** 本轮确认的写入产物摘要，仅用于对比，不能单独授权复用。 */
  readonly artifacts: Map<string, string>;
  /** 运行 id。 */
  readonly runId: string;
  /** 运行日志（未开启持久化时为 undefined）。 */
  readonly log: WorkflowRunLog | undefined;
  /** 各步骤在本轮开始前的尝试次数（续跑时来自日志）。 */
  readonly attemptBase: Map<string, number>;
}
