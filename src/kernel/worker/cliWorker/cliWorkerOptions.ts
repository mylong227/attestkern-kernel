
/**
 * @beta
 * CLI worker 选项。
 */
export interface CliWorkerOptions {
  readonly name: string;
  readonly command: string;
  readonly args: (task: string, workspaceRoot: string) => readonly string[];
  /**
   * 是否经系统 shell 执行。
   * Windows 上 npm 安装的 CLI 常为无扩展名 shell 脚本（如本实现），
   * 不经 shell 会 ENOENT，此类 worker 需置为 true。
   */
  readonly shell?: boolean;
  /**
   * 显式注入的环境变量（在子进程白名单 `KernelEnv.childProcess()` 之上叠加）。
   *
   * 2026-12-12 CR2：外部 harness 只拿白名单；确实需要凭据的 harness（如某 CLI 需要自己的
   * API key）必须在这里**逐个显式**给出，禁止退回继承完整 `process.env`。
   */
  readonly env?: Readonly<Record<string, string>> | undefined;
  /**
   * 单次任务的时间上限（毫秒，缺省 {@link CliWorker.DEFAULT_TIMEOUT_MS}）。
   *
   * 存在理由（2026-09-26 审计 X3/F3）：原先完全没有超时、也没有取消信号，而 `delegate` 在
   * 工具调度器里是串行屏障 —— 一个挂死的 worker 会**永久阻塞整个回合**，且 abort 后子进程成孤儿。
   */
  readonly timeoutMs?: number;
}
