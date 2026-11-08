/** 拒绝来源（当前仅 sandbox 触发升级；审批策略拒绝不升级，避免绕过既定策略）。 */
export const ESCALATION_DENIED_BYS = ['sandbox', 'approval'] as const;

export type EscalationDeniedBy = (typeof ESCALATION_DENIED_BYS)[number];
