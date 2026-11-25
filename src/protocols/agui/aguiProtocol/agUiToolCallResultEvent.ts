import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** TOOL_CALL_RESULT：工具执行结果。 */
export interface AgUiToolCallResultEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'TOOL_CALL_RESULT';
  /** 结果消息 id。 */
  readonly messageId: string;
  /** 工具调用 id。 */
  readonly toolCallId: string;
  /** 结果文本。 */
  readonly content: string;
  /** 角色（固定 tool）。 */
  readonly role?: 'tool';
}
