
/** 收尾结果：落盘覆盖的事件数 + 失败原因（fail-soft 但可观测）。 */
export interface AgentSessionFinish {
  readonly persistedAt: number;
  readonly error: string | undefined;
}
