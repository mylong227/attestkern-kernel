import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** REASONING_MESSAGE_START：思考消息开始。 */
export interface AgUiReasoningStartEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'REASONING_MESSAGE_START';
  /** 消息 id。 */
  readonly messageId: string;
  /** 固定为 reasoning。 */
  readonly role: 'reasoning';
}
