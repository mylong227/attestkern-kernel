import type { AcpStopReason } from "./acpStopReason.ts";

/** session/prompt 响应。 */
export interface AcpPromptResponse {
  readonly _meta?: { readonly 'attestkern/verificationState': 'failed' | 'unverified' };
  /** 结束原因。 */
  readonly stopReason: AcpStopReason;
}
