
/** 与 `spawnSync` 返回结构对齐的结果（`encoding:'utf8'` 形态，stdout/stderr 为字符串）。 */
export interface SpawnSyncLikeUtf8Result {
  /** 退出码；进程未启动（如 ENOENT）时为 `null`。 */
  readonly status: number | null;
  /** 终止信号；无则为 `null`。 */
  readonly signal: NodeJS.Signals | null;
  /** 标准输出（字符串）。 */
  readonly stdout: string;
  /** 标准错误（字符串）。 */
  readonly stderr: string;
  /** 启动失败时的错误（如 ENOENT）；正常退出时为 `undefined`。 */
  readonly error?: Error;
}
