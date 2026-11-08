/** 升级裁决：被沙箱/审批拒绝后，是否申请提权重试。 */
export const ESCALATION_DECISIONS = ['escalate', 'abort'] as const;

export type EscalationDecision = (typeof ESCALATION_DECISIONS)[number];
