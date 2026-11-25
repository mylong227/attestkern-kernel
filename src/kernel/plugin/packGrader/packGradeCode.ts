
/** 评级拒因的**可机读码**（§12.1-4）。 */
export type PackGradeCode =
  | 'sandbox-failed'
  | 'verification-incomplete'
  | 'undeclared-capability'
  | 'critical-evidence'
  | 'declared-high-risk'
  | 'clean';
