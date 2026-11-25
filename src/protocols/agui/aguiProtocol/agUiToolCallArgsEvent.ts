import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** TOOL_CALL_ARGS：工具参数增量。 */
export interface AgUiToolCallArgsEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'TOOL_CALL_ARGS';
  /** 工具调用 id。 */
  readonly toolCallId: string;
  /** 参数 JSON 增量。 */
  readonly delta: string;
}
