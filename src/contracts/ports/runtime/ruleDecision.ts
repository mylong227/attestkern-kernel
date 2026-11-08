/**
 * 三态裁决（allow / deny / ask）的**单一来源**。
 *
 * 此前同一联合类型在三处各写一遍（审批规则 / 权限规则 / 策略效果），新增第四态或改名
 * 需要三处同步，漏一处就是口径漂移（2026-11-07 审计 P2）。各域保留自己的类型名作为
 * 别名，调用点零改动，但底层只有一个定义。
 */
export const RULE_DECISIONS = ['allow', 'deny', 'ask'] as const;

export type RuleDecision = (typeof RULE_DECISIONS)[number];
