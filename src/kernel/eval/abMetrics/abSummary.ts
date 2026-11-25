
/** 单配置汇总。 */
export interface AbSummary {
  /** 运行次数。 */
  readonly runs: number;
  /** 成功次数。 */
  readonly successes: number;
  /** pass@1：单次尝试成功率（successes / runs；0 次运行时为 0）。 */
  readonly passAt1: number;
  /** pass@k：至少一次成功。 */
  readonly passAtK: boolean;
  /** pass^k：k 次全部成功。 */
  readonly passAllK: boolean;
  /** 总 token。 */
  readonly tokens: number;
  /** 总墙钟毫秒。 */
  readonly wallMs: number;
  /** 每成功一次的 token；无成功或 usage 缺失（0）为 null。 */
  readonly tokensPerSolved: number | null;
}
