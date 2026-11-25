import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** REASONING_MESSAGE_END：思考消息结束。 */
export interface AgUiReasoningEndEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'REASONING_MESSAGE_END';
  /** 消息 id。 */
  readonly messageId: string;
}
