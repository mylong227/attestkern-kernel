import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** TEXT_MESSAGE_CONTENT：文本增量。 */
export interface AgUiTextMessageContentEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'TEXT_MESSAGE_CONTENT';
  /** 消息 id。 */
  readonly messageId: string;
  /** 文本增量（非空）。 */
  readonly delta: string;
}
