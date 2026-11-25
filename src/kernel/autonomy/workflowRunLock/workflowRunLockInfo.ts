
/** 锁文件内容（自描述，便于人排查「谁占着」）。 */
export interface WorkflowRunLockInfo {
  /** 持锁进程 id。 */
  readonly pid: number;
  /** 持锁主机名（跨主机时 PID 探测无效，只能靠年龄判定）。 */
  readonly host: string;
  /** 加锁时刻（ISO）。 */
  readonly at: string;
  /** 被锁的运行 id。 */
  readonly runId: string;
}
