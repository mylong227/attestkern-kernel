
/** 单次执行结果（不抛异常，全部状态显式回传）。 */
export interface ShellRunOutcome {
  /** 标准输出的原始字节（未解码，交由调用方按码页解码）。 */
  readonly stdout: Buffer;
  /** 标准错误的原始字节。 */
  readonly stderr: Buffer;
  /** 退出码（被信号终止时为 `null`）。 */
  readonly exitCode: number | null;
  /** 终止信号（未因信号终止时为 `null`）。 */
  readonly signal: string | null;
  /** 是否因超时被终止。 */
  readonly timedOut: boolean;
  /** 输出是否超限被截断（截断同时会终止子进程）。 */
  readonly overflowed: boolean;
  /** 是否因会话取消信号被终止（与超时区分，便于上层给出不同文案）。 */
  readonly aborted: boolean;
  /**
   * 本次结果是否来自「继承控制台」的回退启动（见 {@link ShellProcessRunner.isDllInitFailure}）。
   *
   * `true` = 首次带 `CREATE_NO_WINDOW` 的启动在 DLL 初始化阶段就死了（STATUS_DLL_INIT_FAILED），
   * 本结果由**第二次**（不加该标志、改为继承父进程控制台）的启动产出。诚实上报：调用方据此知道
   * 「命令实际跑过两次」这一事实（首次不可能产生副作用——它连 DLL 都没加载起来）。
   */
  readonly consoleFallback?: boolean;
}
