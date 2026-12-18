import type { AgentResult } from '../runtime/agent/agentResult.ts';

/** Host-owned, durable execution environment for one workflow step. */
export interface WorkflowStepBinding {
  readonly workspaceRoot: string;
  /** 宿主裁决挂起或未保存的步骤后，返回同一会话的恢复结果。 */
  recover?(sessionId: string, signal: AbortSignal): Promise<AgentResult>;
  execute(prompt: string, signal: AbortSignal): Promise<AgentResult>;
}
