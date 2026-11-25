
/** 一次 AG-UI run 的输入（RunAgentInput 的最小子集）。 */
export interface AgUiRunInput {
  /** 会话线程 id（缺省由服务端生成）。 */
  readonly threadId?: string;
  /** 本次 run id（缺省由服务端生成）。 */
  readonly runId?: string;
  /**
   * 历史消息（AG-UI Message 对象）。
   *
   * 非空时作为 `MESSAGES_SNAPSHOT` 在 run 开始时首发（恢复/续跑同样适用）；
   * 空数组或未提供则**不发**该事件（不伪造空快照）。
   */
  readonly messages?: readonly unknown[];
  /** 前端状态。 */
  readonly state?: unknown;
  /** 透传参数。 */
  readonly forwardedProps?: unknown;
}
