import type { WorkflowStepStatus } from "../../../contracts/ports/autonomy/workflowStepStatus.ts";
import type { VerificationState } from "../../../contracts/ports/runtime/completionGate/verificationState.ts";

/** 步骤终态行。 */
export interface WorkflowStepEndLine {
  readonly evidence?: import('./workflowEvidence.ts').WorkflowEvidence;
  readonly artifact?: string;
  readonly recovery?: import('../workflowTypes/workflowStepResult.ts').WorkflowStepResult['recovery'];
  /** 行类型判别符。 */
  readonly t: 'step.end';
  /** 步骤 id。 */
  readonly id: string;
  /** 终态。 */
  readonly status: WorkflowStepStatus;
  /** 第几次尝试。 */
  readonly attempt: number;
  /** 成功时的产出。 */
  readonly output?: string | undefined;
  /** 失败/跳过原因。 */
  readonly error?: string | undefined;
  /** 子智能体步数。 */
  readonly steps: number;
  /** 耗时（毫秒）。 */
  readonly durationMs: number;
  /** 是否因步数耗尽截断。 */
  readonly truncated?: boolean | undefined;
  /** 是否被失控熔断/取消。 */
  readonly aborted?: boolean | undefined;
  /** 子代理收尾时的验证状态（failed/unverified 不得被续跑读作已完成）。 */
  readonly verificationState?: VerificationState | undefined;
  /** 写入时刻（ISO）。 */
  readonly at: string;
}
