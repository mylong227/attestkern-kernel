
/** bootstrap 区间结果。 */
export interface BootstrapResult {
  /** 重采样统计量的均值。 */
  readonly mean: number;
  /** 下分位（默认 2.5%）。 */
  readonly lo: number;
  /** 上分位（默认 97.5%）。 */
  readonly hi: number;
  /** 实际重采样次数。 */
  readonly rounds: number;
}
