import type { AgentResult } from '../runtime/agent.ts';

/** Host-owned, durable execution environment for one workflow step. */
export interface WorkflowStepBinding {
  readonly workspaceRoot: string;
  execute(prompt: string, signal: AbortSignal): Promise<AgentResult>;
}
