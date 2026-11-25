import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** TEXT_MESSAGE_START：助手文本消息开始。 */
export interface AgUiTextMessageStartEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'TEXT_MESSAGE_START';
  /** 消息 id。 */
  readonly messageId: string;
  /** 固定为 assistant。 */
  readonly role: 'assistant';
}
