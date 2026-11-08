/** 审批决定。 */
export const APPROVAL_DECISIONS = ['allow', 'deny'] as const;

export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];
