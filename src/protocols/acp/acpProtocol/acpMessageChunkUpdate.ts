import type { AcpContentBlock } from "./acpContentBlock.ts";

/** 消息类更新（用户 / Agent / 思考）。 */
export interface AcpMessageChunkUpdate {
  /** `user_message_chunk`（仅回放）/ `agent_message_chunk` / `agent_thought_chunk`。 */
  readonly sessionUpdate: 'user_message_chunk' | 'agent_message_chunk' | 'agent_thought_chunk';
  /** 可选消息 id（同一消息的分片共享）。 */
  readonly messageId?: string | undefined;
  /** 内容块。 */
  readonly content: AcpContentBlock;
}
