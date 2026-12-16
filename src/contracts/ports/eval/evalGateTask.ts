/** 一个任务的基线与候选重复试验结果（每项为 0/1）。 */
export interface EvalGateTask {
  readonly baseline: readonly number[];
  readonly candidate: readonly number[];
}
