
/** 能力 broker 的调用请求。 */
export interface WorkerCapabilityCall {
  /** 能力名（如 `fs`）。 */
  readonly capability: string;
  /** 方法名（如 `read` / `write`）。 */
  readonly method: string;
  /** 参数（已由 Worker 序列化）。 */
  readonly params: unknown;
}
