
/** 单来源汇总（P4：来源维度）。 */
export interface SourceStat {
  /** 该来源的中文标签。 */
  readonly label: string;
  /** 该来源用例总数。 */
  readonly total: number;
  /** 该来源恶意数。 */
  readonly malicious: number;
  /** 该来源被检出的恶意数。 */
  readonly detected: number;
  /** 该来源良性数。 */
  readonly benign: number;
  /** 该来源误报数。 */
  readonly fp: number;
  /** 该来源检测率（恶意子集中）。 */
  readonly recall: number;
  /** 该来源误报率（良性子集中）。 */
  readonly fpRate: number;
}
