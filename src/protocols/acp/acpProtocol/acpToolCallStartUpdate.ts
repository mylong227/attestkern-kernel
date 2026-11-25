import type { AcpToolCallUpdate } from "./acpToolCallUpdate.ts";

/** 新建工具调用更新。 */
export interface AcpToolCallStartUpdate extends AcpToolCallUpdate {
  /** 判别字段。 */
  readonly sessionUpdate: 'tool_call';
}
