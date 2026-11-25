
/** 机读问题码：结构不合法、语义不合法（均 fail-closed）。 */
export type DecompositionIssueCode =
  | 'PLAN_SHAPE_INVALID'
  | 'SPEC_SHAPE_INVALID'
  | 'SPEC_MAX_STEPS_INVALID'
  | 'SPEC_REQUIRED_KEYS_EMPTY'
  | 'DUPLICATE_REQUIRED_KEY'
  | 'DUPLICATE_STEP_ID'
  | 'UNKNOWN_DEPENDENCY'
  | 'SELF_DEPENDENCY';
