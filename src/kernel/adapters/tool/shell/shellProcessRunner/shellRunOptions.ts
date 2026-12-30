
/** 单次执行参数。 */
export interface ShellRunOptions {
  /** 工作目录（`undefined` 表示继承进程 cwd）。 */
  readonly cwd: string | undefined;
  /** 子进程环境变量。 */
  readonly env: NodeJS.ProcessEnv;
  /** 超时（毫秒），到时终止子进程并置 `timedOut`。 */
  readonly timeoutMs: number;
  /** 单路（stdout / stderr 各自）缓冲上限（字节），超出即截断并置 `overflowed`。 */
  readonly maxBufferBytes: number;
  /**
   * 是否分配伪终端（PTY）执行：经 GNU `script` 包一层，让 TUI 程序拿到真终端。
   * `true` 时会调用 {@link ShellInvocation.ptyCommand} 得到 `{bin,args}`；
   * 当前平台不可用时该方法会**同步抛出**，由 {@link run} 的 try/catch 转成 reject（上层 fail-closed）。
   * 省略时按 `false` 处理（普通管道执行）。
   */
  readonly pty?: boolean;
  /**
   * 会话取消信号（审计 §1.7）：给出时，取消即**立即终止整棵进程树**并置 `aborted`。
   * 此前该信号根本没被本执行器消费——取消后命令仍会跑到自己的超时（最长 10 分钟），
   * 且只杀直接子进程。省略时行为与改造前逐字一致（零行为变更）。
   */
  readonly signal?: AbortSignal | undefined;
  readonly assertDispatch?: () => void;
}
