
/** GC 报告。 */
export interface SessionGcReport {
  /** 扫描到的会话组数（main + archive）。 */
  readonly groupsScanned: number;
  /** 删除前总字节。 */
  readonly totalBytes: number;
  /** 已删/将删（dry-run）的会话组文件。 */
  readonly deletedGroups: readonly string[];
  /** 已删/将删（dry-run）的孤儿附件。 */
  readonly deletedAttachments: readonly string[];
  /** 实际释放字节（dry-run 时为"将会释放"）。 */
  readonly freedBytes: number;
  /** 删除失败（被锁/无权限）的条目。 */
  readonly skipped: readonly string[];
  /** 是否 dry-run。 */
  readonly dryRun: boolean;
}
