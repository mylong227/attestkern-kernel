
/** 门禁决策结果（与 AAT 的 evaluation result 对齐）。 */
export type AuditDecisionResult =
  | 'allow'
  | 'deny'
  | 'require_approval'
  | 'no_rule'
  | 'unavailable';
