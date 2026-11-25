
/** grep 汇总结果。 */
export interface GrepOutcome {
  /** 各文件的渲染块。 */
  readonly blocks: readonly string[];
  /** 命中处数。 */
  readonly hits: number;
  /** 实际扫描文件数。 */
  readonly scanned: number;
  /** 被跳过的文件数。 */
  readonly skipped: number;
  /** 生效的命中上限。 */
  readonly limit: number;
}
