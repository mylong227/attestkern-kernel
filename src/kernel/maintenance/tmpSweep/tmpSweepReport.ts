
/** 清扫报告。 */
export interface TmpSweepReport {
  /** 扫描到的条目数。 */
  readonly scanned: number;
  /** 命中前缀且超龄的条目（将被/已被删除）。 */
  readonly matched: readonly string[];
  /** 实际删除数。 */
  readonly removed: number;
  /** 跳过（符号链接/删除失败）。 */
  readonly skipped: readonly string[];
  /** 是否 dry-run。 */
  readonly dryRun: boolean;
  /** 错误（不吞：调用方决定打印/上报）。 */
  readonly errors: readonly string[];
}
