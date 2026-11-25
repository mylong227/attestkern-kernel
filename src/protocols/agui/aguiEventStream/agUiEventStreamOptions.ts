
/** 事件流构造参数。 */
export interface AgUiEventStreamOptions {
  /** 会话线程 id。 */
  readonly threadId: string;
  /** 本次 run id。 */
  readonly runId: string;
  /** run 开始/恢复时的历史消息（非空才发 MESSAGES_SNAPSHOT）。 */
  readonly messages?: readonly unknown[] | undefined;
  /** 前端传入的初始状态（非空才在 run 开始时发 STATE_SNAPSHOT）。 */
  readonly initialState?: Readonly<Record<string, unknown>> | undefined;
}
