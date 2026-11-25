
/** 单次交互式执行参数。 */
export interface InteractiveRunOptions {
  /** 工作目录（`undefined` 表示继承进程 cwd）。 */
  readonly cwd: string | undefined;
  /** 子进程环境变量。 */
  readonly env: NodeJS.ProcessEnv;
  /** 超时（毫秒），到时终止子进程并置 `timedOut`。 */
  readonly timeoutMs: number;
  /** 会话取消信号（可选）：中止即终止整棵进程树（与前台 shell 同一口径）。 */
  readonly signal?: AbortSignal | undefined;
}
