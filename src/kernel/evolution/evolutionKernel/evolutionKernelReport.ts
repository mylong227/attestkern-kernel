
/** 一轮 Kernel 体检报告（ring ⑦ 观测面）。 */
export interface EvolutionKernelReport {
  /** 本轮采集的信号数。 */
  readonly signals: number;
  /** 本轮路由进失败挖掘器的失败信号数。 */
  readonly failures: number;
  /** 本轮喂给固化器的成功组合观测数。 */
  readonly successObservations: number;
  /** 失败模式挖掘产出的改进提案摘要（跨轮累积失败历史聚类，频次降序）。 */
  readonly proposals: readonly string[];
  /**
   * 成功侧蒸馏产出的**工作流模板候选**名（E1+ 双源的成功半边；跨轮累积成功历史聚类）。
   *
   * 为什么必须进报告：接了却不报等于「声明未接线」——运维看不到这一路是否真在产出。
   */
  readonly workflowTemplates: readonly string[];
  /** 本轮评估的候选数。 */
  readonly evaluated: number;
  /** 本轮晋升数（已过内层全部门禁且完成晋升回调）。 */
  readonly promoted: number;
  /** 本轮晋升前落下的快照 seq（无晋升或无台账为 undefined）。 */
  readonly snapshotSeq?: number | undefined;
  /** 本轮入档候选数。 */
  readonly archived: number;
  /** 本轮复活并排入下轮重入流的候选数（复核次数超限者不计入）。 */
  readonly revived: number;
  /** 重入队列当前长度（待复核者）。 */
  readonly reentryPending: number;
  /** 降级口径（如信号源缺失 / 档案缺失——装配缺件时如实申报，不静默）。 */
  readonly degraded: readonly string[];
  /** ring ⑥ 执行体转正明细（CRISPR 改进 + 越阈结晶；未装配执行体时为 undefined）。 */
}
