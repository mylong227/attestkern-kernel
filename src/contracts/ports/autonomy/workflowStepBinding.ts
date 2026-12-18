import type { AgentResult } from '../runtime/agent/agentResult.ts';

/** Host-owned, durable execution environment for one workflow step. */
export interface WorkflowStepBinding {
  readonly workspaceRoot: string;
  /** 宿主裁决挂起或未保存的步骤后，返回同一会话的恢复结果。 */
  recover?(sessionId: string, signal: AbortSignal): Promise<AgentResult>;
  /** 核对上次可能已生效的写入。返回已确认结果，或明确允许重试一次。 */
  reconcile?(prompt: string, signal: AbortSignal, idempotencyKey?: string): Promise<AgentResult | 'retry'>;
  /** 初次执行、重试和恢复共享同一键，宿主用它关联业务写入与已确认回执。 */
  execute(prompt: string, signal: AbortSignal, idempotencyKey?: string): Promise<AgentResult>;
}
