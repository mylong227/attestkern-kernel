
/** 构造选项。 */
export interface WorkspaceFileCoordinatorOptions {
  /** 进程内写锁等待（毫秒）。 */
  readonly writeWaitMs?: number | undefined;
  /** 进程内读锁等待（毫秒）。 */
  readonly readWaitMs?: number | undefined;
  /** 跨进程锁等待（毫秒）。 */
  readonly processWaitMs?: number | undefined;
  /** 跨进程租约（毫秒）。 */
  readonly leaseMs?: number | undefined;
}
