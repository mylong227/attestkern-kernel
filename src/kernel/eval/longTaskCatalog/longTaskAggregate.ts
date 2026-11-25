
/** 任务集汇总。 */
export interface LongTaskAggregate {
  /** 任务数。 */
  readonly tasks: number;
  /** 总运行次数。 */
  readonly runs: number;
  /** 成功次数。 */
  readonly successes: number;
  /** pass@1：单次尝试成功率（successes / runs；0 次运行时为 0）。 */
  readonly passAt1: number;
  /** 任务级 pass@k：至少一次成功的任务占比。 */
  readonly passAtK: number;
  /** 任务级 pass^k：k 次全成功的任务占比。 */
  readonly passAllK: number;
  /** 总 token。 */
  readonly tokens: number;
  /** 每成功一次的 token（无成功/无 usage 为 null）。 */
  readonly tokensPerSolved: number | null;
  /** 总墙钟毫秒。 */
  readonly wallMs: number;
}
