
/** 单个后台作业的可观测状态。 */
export interface BackgroundJob {
  /** 作业 id（短、稳定、可读，如 `bg-1`）。 */
  readonly id: string;
  /** 子进程 pid（spawn 失败时为 `undefined`）。 */
  readonly pid: number | undefined;
  /** 原始命令文本。 */
  readonly command: string;
  /**
   * 作业归属的会话 id（2026-12-12 CR R4/p19-1）。
   *
   * 一个 Runtime 服务多个会话：`list/status/output/kill` 只对本会话可见/可操作；
   * 宿主事后归因也靠这个字段（此前快照里没有任何归属信息）。
   */
  readonly sessionId: string;
  /** 输出日志文件绝对路径（stdout + stderr 合流）。 */
  readonly logFile: string;
  /** 启动时刻（毫秒时间戳）。 */
  readonly startedAt: number;
  /** 状态：运行中 / 已退出 / 已被 kill。 */
  readonly status: 'running' | 'exited' | 'killed';
  /** 退出码（未知时为 `null`）。 */
  readonly exitCode: number | null;
}
