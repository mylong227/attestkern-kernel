
/** 与 `spawnSync` 返回结构对齐的结果（Buffer 形态）。 */
export interface SpawnSyncLikeResult {
  /** 退出码；进程未启动（如 ENOENT）时为 `null`。 */
  readonly status: number | null;
  /** 终止信号；无则为 `null`。 */
  readonly signal: NodeJS.Signals | null;
  /** 标准输出（依 `encoding`）。 */
  readonly stdout: string | Buffer;
  /** 标准错误（同上）。 */
  readonly stderr: string | Buffer;
  /** 启动失败时的错误（如 ENOENT）；正常退出时为 `undefined`。 */
  readonly error?: Error;
}
