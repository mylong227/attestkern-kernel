/** 挂起请求类别：审批门禁 / 向人提问 / 沙箱提权升级。 */
export const PENDING_REQUEST_KINDS = ['approval', 'question', 'escalation'] as const;

export type PendingRequestKind = (typeof PENDING_REQUEST_KINDS)[number];
