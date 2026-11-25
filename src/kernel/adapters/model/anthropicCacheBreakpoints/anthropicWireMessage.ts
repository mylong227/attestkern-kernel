import type { AnthropicWireBlock } from "./anthropicWireBlock.ts";

/** wire 层消息（`content` 可为纯字符串或 block 数组）。 */
export interface AnthropicWireMessage {
  /** 角色（system 已由适配器剥离，此处只应出现 user/assistant）。 */
  readonly role: string;
  /** 内容：纯文本或分段 block 数组。 */
  readonly content: string | readonly AnthropicWireBlock[];
}
