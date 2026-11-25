import type { ReceiptSignature } from "../actionReceipt.ts";
import type { AuditBundle } from "../auditBundle.ts";

/** 已签名审计包。 */
export interface SignedAuditBundle {
  readonly bundle: AuditBundle;
  readonly signature: ReceiptSignature;
}
