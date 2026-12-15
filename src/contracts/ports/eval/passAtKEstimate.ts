/**
 * 按指定 k 的可靠性估计（τ-bench 无偏口径）。
 *
 * 与 `AbSummary.passAtK`（布尔：k 次里至少一次成功）不同，这里给出**概率估计**：
 * - `passAtK = 1 - C(n-c, k) / C(n, k)`：k 次里至少一次成功的无偏概率；
 * - `passPowK = C(c, k) / C(n, k)`：k 次全部成功的无偏概率。
 */
export interface PassAtKEstimate {
  /** 试验总次数。 */
  readonly n: number;
  /** 成功次数。 */
  readonly successes: number;
  /** 单次尝试成功率（successes / n；n=0 为 0）。 */
  readonly passAt1: number;
  /** 估计所用的 k（非法输入退化为 0）。 */
  readonly k: number;
  /** pass@k：至少一次成功的无偏估计，落在 [0,1]。 */
  readonly passAtK: number;
  /** pass^k：全部成功的无偏估计，落在 [0,1]。 */
  readonly passPowK: number;
}
