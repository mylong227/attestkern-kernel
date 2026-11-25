
/** 工具族缺省限额（`limits.tools`）。 */
export interface ToolsLimits {
  /** `web_fetch` 的缺省抓取超时（毫秒；调用参数仍可逐次覆盖）。 */
  readonly webFetchTimeoutMs: number;
  /** `web_fetch` 的缺省响应体字节上限（调用参数仍可逐次覆盖）。 */
  readonly webFetchMaxBytes: number;
  /** 前台 shell 并发上限（`FairSessionScheduler` 总槽位）。 */
  readonly shellConcurrency: number;
  /** 单会话 shell 排队上限。 */
  readonly shellQueuePerSession: number;
  /** 全部会话 shell 排队总上限。 */
  readonly shellQueueTotal: number;
}
