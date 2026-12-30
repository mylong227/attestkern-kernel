import type { AgentResult } from '../runtime/agent/agentResult.ts';

/** Host-owned, durable execution environment for one workflow step. */
export interface WorkflowStepBinding {
  readonly workspaceRoot: string;
  /** 宿主裁决挂起或未保存的步骤后，返回同一会话的恢复结果。 */
  recover?(sessionId: string, signal: AbortSignal): Promise<AgentResult>;
  /** 核对原写入和当前产物。仅确认从未生效时才允许返回 retry；未知时抛错。 */
  reconcile?(prompt: string, signal: AbortSignal, idempotencyKey?: string): Promise<AgentResult | 'retry'>;
  /**
   * 初次执行、重试和恢复共享同一键。需自动回滚时，宿主在每次写入成功后立即提交
   * 工作区相对路径与写前/写后字节的 SHA-256，缺失用 null 表示。不得从失败现场倒推。
   */
  execute(prompt: string, signal: AbortSignal, idempotencyKey?: string, recordWrite?: (change: {
    readonly path: string;
    readonly before: string | null;
    readonly after: string | null;
  }) => void): Promise<AgentResult>;
}
