
/** 配对比较结果。 */
export interface PairedDelta {
  /** 对齐的 run 数（两配置同 k）。 */
  readonly n: number;
  /** B 相对 A 的成功率差（正值 = B 更好）。 */
  readonly successDelta: number;
  /** B/A 的 token 总量比（A 为 0 时为 null）。 */
  readonly tokenRatio: number | null;
  /**
   * 成功率差的配对 bootstrap 95% 置信区间（2000 次重采样，固定种子 ⇒ 可复算）。
   * n < 3 时退化为 `[successDelta, successDelta]`（样本太少，不假装有区间）。
   */
  readonly successDeltaCi95: readonly [number, number];
  /**
   * 80% 区间的半宽（bootstrap 的 q90−q10 再除 2），作为「可检测效应」的近似。
   * 这是**观测数据驱动**的近似，不是正式功效分析；n 小或全同向时可能为 0。
   */
  readonly mde80: number;
}
