
/** 内部可变记录（对外只暴露不可变的 {@link BackgroundJob} 快照）。 */
export interface MutableJob {
  readonly id: string;
  readonly pid: number | undefined;
  readonly command: string;
  readonly logFile: string;
  readonly startedAt: number;
  status: 'running' | 'exited' | 'killed';
  exitCode: number | null;
}
