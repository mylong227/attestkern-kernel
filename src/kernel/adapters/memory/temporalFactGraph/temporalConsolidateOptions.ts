
/** 巩固选项。 */
export interface TemporalConsolidateOptions {
  /**
   * 是否保留已关闭/过期边（默认 `false` ＝ 剪除）。
   *
   * 默认剪除的理由：图是**派生索引**（事实仍完整留在 `FileLongTermMemory` 的 JSONL 里），
   * 保留关闭边只会让索引膨胀；显式 `true` 时保留以供审计（仍不参与召回）。
   */
  readonly keepClosed?: boolean | undefined;
}
