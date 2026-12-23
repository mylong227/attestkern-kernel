import type { EmbeddingPort } from '../../../contracts/ports/model/embedding/embeddingPort.ts';
import type { ToolResultPipelineOptions } from '../loop/toolResultPipeline/toolResultPipelineOptions.ts';
import type { ContextProjectionDeps } from './contextProjectionDeps.ts';
import type { ModelInvocationDeps } from './modelInvocationDeps.ts';
import type { StepAccountingDeps } from './stepAccountingDeps.ts';
import type { ToolBatchDeps } from './toolBatchDeps.ts';
import type { ToolCapflowDeps } from './toolCapflowDeps.ts';
import type { ToolResultRecorderDeps } from './toolResultRecorderDeps.ts';
import type { ToolSecurityDeps } from './toolSecurityDeps.ts';

/**
 * 仅用于冻结的 /runtime 构造签名。按旧约定允许省略未启用的能力。
 * 宿主迁离该入口并完成弃用期后，由运行时装配层随旧构造器一起删除。
 */
export interface StepRunnerDeps extends Partial<
  ModelInvocationDeps & ContextProjectionDeps & ToolCapflowDeps & ToolResultRecorderDeps &
  ToolResultPipelineOptions & StepAccountingDeps & Omit<ToolBatchDeps, 'access'> &
  Omit<ToolSecurityDeps, 'accounting' | 'cta'>
> {
  readonly model: ModelInvocationDeps['model'];
  readonly tools: ToolBatchDeps['tools'];
  readonly approvals: ToolCapflowDeps['approvals'];
  readonly sandbox: ToolSecurityDeps['sandbox'];
  readonly recorder: ModelInvocationDeps['recorder'];
  readonly sessionId: string;
  readonly repoMapContext: ToolResultRecorderDeps['repoMapContext'];
  readonly ctaMode?: ToolSecurityDeps['cta']['mode'] | undefined;
  readonly ctaStepUp?: ToolSecurityDeps['cta']['stepUp'];
  readonly ctaSigner?: ToolSecurityDeps['cta']['signer'];
  readonly ctaAttestationBuilder?: ToolSecurityDeps['cta']['attestationBuilder'];
  readonly taintEvaluator?: ToolSecurityDeps['cta']['taintEvaluator'];
  /** 旧输入保留这两个字段。生产路径只在代码图工厂创建时消费。 */
  readonly repoMapEnabled?: boolean | undefined;
  readonly embedding?: EmbeddingPort | undefined;
}
