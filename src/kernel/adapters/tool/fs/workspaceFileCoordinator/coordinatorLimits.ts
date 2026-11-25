
/** 生效的等待/租约参数（合并成一个字段，避免类成员膨胀）。 */
export interface CoordinatorLimits {
  /** 进程内写锁等待（毫秒）。 */
  readonly writeWaitMs: number;
  /** 进程内读锁等待（毫秒）。 */
  readonly readWaitMs: number;
  /** 跨进程锁等待（毫秒）。 */
  readonly processWaitMs: number;
  /** 跨进程租约（毫秒）。 */
  readonly leaseMs: number;
}
