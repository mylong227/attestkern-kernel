import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** TOOL_CALL_END：工具调用结束。 */
export interface AgUiToolCallEndEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'TOOL_CALL_END';
  /** 工具调用 id。 */
  readonly toolCallId: string;
}
