
/** 多样性守卫选项。 */
export interface DiversityGuardOptions {
  /** 同指纹最大副本数（默认 2：允许一主一备，第三份起拒）。 */
  readonly maxDuplicates?: number;
  /** 塌缩告警阈值：准入后去重率（distinct / admitted）低于此值即告警。默认 0.5（恰为配额 2 的构造下界——告警只在调用方传入更紧阈值时有意义，如 0.8）。 */
  readonly minDistinctRatio?: number;
}
