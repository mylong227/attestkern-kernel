
/**
 * @beta
 * 审批裁决（与 Rust RuleDecision 对齐）。
 */
export interface NativeDecision {
  decision: 'allow' | 'deny' | 'ask';
  [key: string]: unknown;
}
