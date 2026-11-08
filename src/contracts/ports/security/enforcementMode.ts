/**
 * 生效模式：`off` 不跑；`shadow` 跑但不改行为（只记）；`enforce` 跑且生效。
 */
export const ENFORCEMENT_MODES = ['off', 'shadow', 'enforce'] as const;

export type EnforcementMode = (typeof ENFORCEMENT_MODES)[number];
