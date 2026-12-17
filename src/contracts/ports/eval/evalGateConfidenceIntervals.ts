/** 评测门禁的 95% 分层 bootstrap 置信区间（点估计的比较证据）。 */
export interface EvalGateConfidenceIntervals {
  readonly baselinePassAtK: readonly [number, number];
  readonly candidatePassAtK: readonly [number, number];
  readonly baselinePassPowK: readonly [number, number];
  readonly candidatePassPowK: readonly [number, number];
  readonly deltaRate: readonly [number, number];
}
