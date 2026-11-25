import type { AcpStopReason } from "./acpStopReason.ts";

/** session/prompt 响应。 */
export interface AcpPromptResponse {
  /** 结束原因。 */
  readonly stopReason: AcpStopReason;
}
