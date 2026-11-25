
/** 档案更新结果（Kernel 体检报告数据源）。 */
export interface ArchiveUpdateOutcome {
  /** 本轮入档候选数。 */
  readonly archived: number;
  /** 本轮复活并排入下轮重入流的候选数（复核超限者不计入）。 */
  readonly revived: number;
}
