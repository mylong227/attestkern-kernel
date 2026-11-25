
/** 一次接受判定的记录（审计/重放用）。 */
export interface AcceptanceDecision {
  /** 是否接受候选。 */
  readonly accepted: boolean;
  /** 判定时温度。 */
  readonly temperature: number;
  /** 劣解被接受的概率（劣解时 = exp(−Δ/T)；优解恒 1）。 */
  readonly probability: number;
}
