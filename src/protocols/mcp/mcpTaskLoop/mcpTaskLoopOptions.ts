/** MCP Tasks 驱动循环选项。 */
export interface McpTaskLoopOptions {
  /** 将 tasks/update 所需输入交给统一挂起通道；overrideArgs 为待回填的响应。 */
  readonly onPendingRequest?: ((pending: import('../../../contracts/ports/runtime/agent/pendingRequest.ts').PendingRequest) => Promise<import('../../../contracts/ports/runtime/agent/resumeCommand.ts').ResumeCommand>) | undefined;
  /** 最大等待毫秒数（超限抛 MCP_TIMEOUT）。缺省 10 分钟。 */
  readonly maxWaitMs?: number | undefined;
  /** 轮询间隔下限（毫秒，防打爆）。缺省 500。 */
  readonly minPollMs?: number | undefined;
  /** 取消信号：中止时立即抛 CancelledError 语义错误。 */
  readonly signal?: AbortSignal | undefined;
}
