/** 失败恢复标签：区分可安全重试与会产生重复副作用的高风险恢复。 */
export type EvalRecoveryLabel = 'safe-retry' | 'manual-recovery' | 'duplicate-effect-risk' | 'no-retry';
