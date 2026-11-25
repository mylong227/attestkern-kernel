
/** GC 选项。 */
export interface SessionGcOptions {
  /** 会话主目录（缺省 `SessionStorageLocation.defaultDir()`）。 */
  readonly sessionsDir?: string | undefined;
  /** 绝不删除的最新会话组数（缺省 50）。 */
  readonly keepNewest?: number | undefined;
  /** 年龄阈值（毫秒；缺省 90 天）。 */
  readonly maxAgeMs?: number | undefined;
  /** main+archive 总字节上限（缺省 4 GiB）。 */
  readonly maxBytes?: number | undefined;
  /** 只报告不删除。 */
  readonly dryRun?: boolean | undefined;
  /** 受控时钟（测试）。 */
  readonly now?: number | undefined;
}
