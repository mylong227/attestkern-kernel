import type { StepRunnerDeps } from './stepRunnerDeps.ts';

/** 工具结果落盘协作者（`ToolResultRecorder`）实际读取的依赖字段（阶段4步骤4-b）。 */
export type ToolResultRecorderDeps = Pick<
  StepRunnerDeps,
  'hooks' | 'repoMapContext' | 'supervisor' | 'turnDiff' | 'workspaceRoot'
>;
