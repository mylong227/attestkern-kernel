
/** 单类别汇总。 */
export interface CategoryStat {
  /** 该类别用例总数。 */
  readonly total: number;
  /** 该类别被检出的（恶意且拦截）数。 */
  readonly detected: number;
  /** 该类别误报（良性且拦截）数。 */
  readonly fp: number;
  /** 该类别检测率（恶意子集中）。 */
  readonly recall: number;
  /** 该类别误报率（良性子集中）。 */
  readonly fpRate: number;
}
