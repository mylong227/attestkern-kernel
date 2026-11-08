/** 决策原语类型。 */
export const DECISION_KINDS = ['choice', 'score', 'noul'] as const;

export type DecisionKind = (typeof DECISION_KINDS)[number];
