/** 挂起请求类别：审批 / 提问 / 提权 / 任务输入。 */
export const PENDING_REQUEST_KINDS = ['approval', 'question', 'escalation', 'task_input'] as const;

export type PendingRequestKind = (typeof PENDING_REQUEST_KINDS)[number];
