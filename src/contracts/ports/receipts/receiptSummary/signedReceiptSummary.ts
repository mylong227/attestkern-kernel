import type { ReceiptSignature } from "../actionReceipt.ts";
import type { ReceiptChainSummary } from './receiptChainSummary.ts';

/** 已签名的链尾摘要（对 `JCS(summary)` 字节签名）。 */
export interface SignedReceiptSummary {
  readonly summary: ReceiptChainSummary;
  readonly signature: ReceiptSignature;
}
