
/** 单个后台作业的可观测状态。 */
export interface BackgroundJob {
  /** 作业 id（短、稳定、可读，如 `bg-1`）。 */
  readonly id: string;
  /** 子进程 pid（spawn 失败时为 `undefined`）。 */
  readonly pid: number | undefined;
  /** 原始命令文本。 */
  readonly command: string;
  /** 输出日志文件绝对路径（stdout + stderr 合流）。 */
  readonly logFile: string;
  /** 启动时刻（毫秒时间戳）。 */
  readonly startedAt: number;
  /** 状态：运行中 / 已退出 / 已被 kill。 */
  readonly status: 'running' | 'exited' | 'killed';
  /** 退出码（未知时为 `null`）。 */
  readonly exitCode: number | null;
}
