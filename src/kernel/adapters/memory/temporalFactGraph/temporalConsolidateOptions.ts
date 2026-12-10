
/** 巩固选项。 */
export interface TemporalConsolidateOptions {
  /**
   * 是否保留已关闭/过期边（默认 `false` ＝ 剪除）。
   *
   * 仅控制当前视图；历史时点索引始终保留，固化不能改变 recallAt 的答案。
   */
  readonly keepClosed?: boolean | undefined;
}
