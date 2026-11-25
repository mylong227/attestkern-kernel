import type { AcpToolCallUpdate } from "./acpToolCallUpdate.ts";

/** 工具调用更新。 */
export interface AcpToolCallUpdateUpdate extends AcpToolCallUpdate {
  /** 判别字段。 */
  readonly sessionUpdate: 'tool_call_update';
}
