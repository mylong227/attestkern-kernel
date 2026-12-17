/** 评测失败分类法（来自真实 incident 的固定 12 类；禁止用自由字符串替代）。 */
export type EvalFailureClass =
  | 'tool_selection'
  | 'invalid_arguments'
  | 'execution_error'
  | 'timeout'
  | 'permission_denied'
  | 'context_missing'
  | 'memory_failure'
  | 'planning_failure'
  | 'verification_failure'
  | 'budget_exceeded'
  | 'protocol_error'
  | 'unknown';
