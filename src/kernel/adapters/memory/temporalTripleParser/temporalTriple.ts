
/**
 * 抽取结果（已归一化的三元组）。
 */
export interface TemporalTriple {
  /** 归一化主语。 */
  readonly subject: string;
  /** 归一化谓词。 */
  readonly predicate: string;
  /** 归一化宾语。 */
  readonly object: string;
}
