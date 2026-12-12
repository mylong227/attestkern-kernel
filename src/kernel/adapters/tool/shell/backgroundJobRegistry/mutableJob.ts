/** 内部可变记录（对外只暴露不可变的 {@link BackgroundJob} 快照）。 */
export interface MutableJob {
  readonly id: string;
  readonly pid: number | undefined;
  readonly command: string;
  /** 作业归属的会话 id（非本会话不可见/不可操作）。 */
  readonly sessionId: string;
  readonly logFile: string;
  readonly startedAt: number;
  status: 'running' | 'exited' | 'killed';
  exitCode: number | null;
  /** 作业结束（exit/error/淘汰）时只跑一次的释放回调（沙箱临时工件等）。 */
  onFinished?: (() => void) | undefined;
}
