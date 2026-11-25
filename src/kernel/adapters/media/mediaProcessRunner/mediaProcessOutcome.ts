
/** 单次子进程执行结果（全部状态显式回传，不抛异常）。 */
export interface MediaProcessOutcome {
  /** 退出码（被信号终止或未启动时为 `null`）。 */
  readonly exitCode: number | null;
  /** stdout 字节（可能被截断）。 */
  readonly stdout: Buffer;
  /** stderr 文本（已按上限截断）。 */
  readonly stderr: string;
  /** 是否因超时被杀。 */
  readonly timedOut: boolean;
  /** 是否因取消信号被杀（2026-11-12 审计：取消与超时同构三段式，状态如实回传）。 */
  readonly aborted?: boolean | undefined;
  /** stdout 是否被上限截断。 */
  readonly truncated: boolean;
  /** 启动失败原因（如 `ENOENT`）；正常启动后为 `undefined`。 */
  readonly spawnError: string | undefined;
}
