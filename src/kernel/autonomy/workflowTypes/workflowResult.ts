import type { WorkflowStepResult } from './workflowStepResult.ts';

/**
 * @beta
 * 工作流整体结果。
 */
export interface WorkflowResult {
  /** 是否全部步骤成功或**设计内跳过**（`blocked`/`cancelled`/`failed` 一律为 false）。 */
  readonly ok: boolean;
  /** 隔离步骤成功后父工作树的独立验收结论。 */
  readonly integration?: import('../workflowIsolation/workflowIntegration.ts').WorkflowIntegration;
  /** 各步结果（拓扑序）。 */
  readonly steps: readonly WorkflowStepResult[];
  /** 成功步骤的输出（id → output），供后续消费。 */
  readonly blackboard: Readonly<Record<string, string>>;
  /** 本次运行 id（`persist` 开启时可用它 `resume` 续跑）。 */
  readonly runId: string;
  /** 续跑时**复用产出**（未重跑）的步骤 id 列表。 */
  readonly resumed: readonly string[];
  /** 全部步骤累计模型 token 用量（父回合派生成本回灌依据；全未上报时缺省）。 */
  readonly usageTokens?: number | undefined;
}
