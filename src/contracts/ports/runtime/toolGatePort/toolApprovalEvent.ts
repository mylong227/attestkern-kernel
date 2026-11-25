
/** 审批观测事件（供 AAT approval 记录；不改变门禁语义）。 */
export interface ToolApprovalEvent {
  readonly phase: 'request' | 'answer';
  readonly sessionId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly target: string;
  readonly approved?: boolean | undefined;
  readonly reason?: string | undefined;
}
