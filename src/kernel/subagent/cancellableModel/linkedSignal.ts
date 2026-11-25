
/** 与父信号联动的一次性信号绑定（dispose 解绑监听，避免长会话上监听器堆积）。 */
export interface LinkedSignal {
  /** 转发后的取消信号（父信号或「父∪子」的合并信号）。 */
  readonly signal: AbortSignal;
  /** 解绑监听（请求结束后调用，幂等）。 */
  dispose(): void;
}
