import { WorkflowRunLog } from "../workflowRunLog.ts";

/** 调度上下文（本次运行的持久化与尝试计数，供各步骤记录用）。 */
export interface RunContext {
  /** 运行 id。 */
  readonly runId: string;
  /** 运行日志（未开启持久化时为 undefined）。 */
  readonly log: WorkflowRunLog | undefined;
  /** 各步骤在本轮开始前的尝试次数（续跑时来自日志）。 */
  readonly attemptBase: ReadonlyMap<string, number>;
}
