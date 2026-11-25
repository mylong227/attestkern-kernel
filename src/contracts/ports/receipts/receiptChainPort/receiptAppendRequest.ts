import type { ReceiptAction } from "../receiptPayload.ts";

/** 追加请求。 */
export interface ReceiptAppendRequest {
  /** 回执归属会话。 */
  readonly sessionId: string;
  readonly action: ReceiptAction;
  /** 保留期截止（ISO 8601；缺省用链选项 `retentionDays` 或不承诺）。 */
  readonly retentionUntil?: string | undefined;
  /** 跨 agent 委托绑定（缺省不绑定）。 */
  readonly counterpartyBinding?: { readonly envelopeHash: string } | undefined;
}
