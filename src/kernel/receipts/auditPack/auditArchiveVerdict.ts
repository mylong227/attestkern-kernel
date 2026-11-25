import type { ReceiptProblem } from "../../../contracts/ports/receipts/auditPack.ts";

/** 流式复核结果（启动接管用；不保留逐条 verdict，内存有界）。 */
export interface AuditArchiveVerdict {
  readonly ok: boolean;
  readonly receiptCount: number;
  readonly tailHash: string;
  readonly problems: readonly ReceiptProblem[];
  /** 问题列表在达到上限后被截断（仍有问题 ⇒ 结论已是不通过）。 */
  readonly problemsTruncated: boolean;
}
