import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** TEXT_MESSAGE_END：文本消息结束。 */
export interface AgUiTextMessageEndEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'TEXT_MESSAGE_END';
  /** 消息 id。 */
  readonly messageId: string;
}
