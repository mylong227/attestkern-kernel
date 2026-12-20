import type { StepRunnerDeps } from './stepRunnerDeps.ts';

/**
 * 上下文投影协作者（`StepContextBuilder`）实际读取的依赖字段（阶段4步骤4-b）。
 *
 * 字段类型以 {@link StepRunnerDeps} 为单一真源，这里只声明「消费面」：
 * 装配器仍提供全量 deps，但协作者编译期只能看到这 20 个字段，
 * 防止后续新增字段被无意间当作上下文投影的输入。
 */
export type ContextProjectionDeps = Pick<
  StepRunnerDeps,
  | 'attachmentRoot'
  | 'budgetDegrade'
  | 'budgetMeter'
  | 'compactor'
  | 'contextPolicy'
  | 'contextWindowTokens'
  | 'discovery'
  | 'embedding'
  | 'flags'
  | 'fragments'
  | 'projectInstructionsEnabled'
  | 'projectInstructionsLoader'
  | 'recorder'
  | 'repoMapContext'
  | 'repoMapEnabled'
  | 'retrievalContext'
  | 'sessionId'
  | 'sessionState'
  | 'tools'
  | 'workspaceRoot'
>;
