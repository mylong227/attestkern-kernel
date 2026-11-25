import type { AcpContentBlock } from "./acpContentBlock.ts";

/** session/prompt 请求。 */
export interface AcpPromptRequest {
  /** 目标会话 id。 */
  readonly sessionId: string;
  /** 用户消息内容块。 */
  readonly prompt: readonly AcpContentBlock[];
}
