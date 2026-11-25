import type { ReceiptSignature } from "../actionReceipt.ts";
import type { ExecutionCertificate } from "../executionCertificate.ts";

/** 已签名执行证书（对 `JCS(certificate)` 字节签名）。 */
export interface SignedExecutionCertificate {
  readonly certificate: ExecutionCertificate;
  readonly signature: ReceiptSignature;
}
