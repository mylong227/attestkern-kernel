import type { ReceiptSignature } from "../actionReceipt.ts";
import type { DisclosurePack } from "../disclosurePack.ts";

/** 已签名披露包（对 `JCS(pack)` 签名）。 */
export interface SignedDisclosurePack {
  readonly pack: DisclosurePack;
  readonly signature: ReceiptSignature;
}
