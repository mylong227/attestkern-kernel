import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** REASONING_MESSAGE_CONTENT：思考增量。 */
export interface AgUiReasoningContentEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'REASONING_MESSAGE_CONTENT';
  /** 消息 id。 */
  readonly messageId: string;
  /** 思考增量。 */
  readonly delta: string;
}
