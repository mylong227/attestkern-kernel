/** Benjamini–Hochberg FDR 校正结果：每个原假设的校正后 q 值。 */
export interface FdrAdjustment {
  /** 输入的 p 值个数。 */
  readonly m: number;
  /** 与输入同序的 q 值（BH 单调化后）。 */
  readonly qValues: readonly number[];
}
