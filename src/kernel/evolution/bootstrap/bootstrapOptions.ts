
/** bootstrap 选项。 */
export interface BootstrapOptions {
  /** 重采样次数（默认 2000，与 T2 的方法一致）。 */
  readonly rounds?: number;
  /** PRNG 种子（默认 {@link DEFAULT_BOOTSTRAP_SEED}）；同种子同结果。 */
  readonly seed?: number;
  /** 显著性水平（默认 0.05 ⇒ 95% 置信区间）。 */
  readonly alpha?: number;
}
