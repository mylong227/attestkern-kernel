
/** 清扫选项。 */
export interface TmpSweepOptions {
  /** 临时根目录（缺省 os.tmpdir）。 */
  readonly tmpDir?: string | undefined;
  /** 年龄阈值（毫秒；缺省 24h）。 */
  readonly olderThanMs?: number | undefined;
  /** 只报告不删除。 */
  readonly dryRun?: boolean | undefined;
  /** 受控时钟（测试）。 */
  readonly now?: number | undefined;
  /** 允许的前缀（测试可覆盖）。 */
  readonly prefixes?: readonly string[] | undefined;
}
