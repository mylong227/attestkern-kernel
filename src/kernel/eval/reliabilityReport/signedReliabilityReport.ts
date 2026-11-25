import type { ReceiptSignature } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { ReliabilityReport } from "../reliabilityReport.ts";

/** 已签名报告。 */
export interface SignedReliabilityReport {
  readonly report: ReliabilityReport;
  readonly signature: ReceiptSignature;
}
