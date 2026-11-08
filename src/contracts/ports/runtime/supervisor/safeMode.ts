/**
 * 监督模式（FDIR 分级状态机）。
 */
export const SAFE_MODES = ['nominal', 'degraded', 'safe', 'locked'] as const;

/** 监督模式（值表唯一，类型由值表推导）。 */
export type SafeMode = (typeof SAFE_MODES)[number];
