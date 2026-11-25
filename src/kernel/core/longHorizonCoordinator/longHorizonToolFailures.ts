
/** 工具失败统计（progress.md 只写计数与少量名字，不写全部输出）。 */
export interface LongHorizonToolFailures {
  /** 本回合失败的工具结果条数。 */
  readonly count: number;
  /** 失败工具名（去重，按首次出现顺序；最多 8 个）。 */
  readonly names: readonly string[];
}
