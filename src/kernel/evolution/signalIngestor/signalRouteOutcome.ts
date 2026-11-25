
/** 信号路由结果（Kernel 体检报告数据源）。 */
export interface SignalRouteOutcome {
  /** 路由进失败挖掘器的失败信号数。 */
  readonly failures: number;
  /** 喂给固化器的成功组合观测数。 */
  readonly successes: number;
  /** 喂给成功侧蒸馏器的成功观测数（E1+；不含被 provenance/成员数挡下的信号）。 */
  readonly distilled: number;
}
