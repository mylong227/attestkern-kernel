import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** MESSAGES_SNAPSHOT：run 开始/恢复时的全量消息快照（无历史则不发）。 */
export interface AgUiMessagesSnapshotEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'MESSAGES_SNAPSHOT';
  /** 消息列表（AG-UI Message 对象，原样透传）。 */
  readonly messages: readonly unknown[];
}
