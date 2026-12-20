import type { StepRunnerDeps } from './stepRunnerDeps.ts';

/** 能力数据流闸协作者（`StepToolCapflow`）实际读取的依赖字段（阶段4步骤4-b）。 */
export type ToolCapflowDeps = Pick<
  StepRunnerDeps,
  | 'approvals'
  | 'approvalSuspend'
  | 'capflowInheritedTask'
  | 'gate'
  | 'recorder'
  | 'signal'
>;
