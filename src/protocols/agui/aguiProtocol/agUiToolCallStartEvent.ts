import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** TOOL_CALL_START：工具调用开始。 */
export interface AgUiToolCallStartEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'TOOL_CALL_START';
  /** 工具调用 id。 */
  readonly toolCallId: string;
  /** 工具名。 */
  readonly toolCallName: string;
  /** 父消息 id（可选）。 */
  readonly parentMessageId?: string;
}
