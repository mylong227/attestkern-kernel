import type { ReceiptProblemCode } from "./receiptProblemCode.ts";

/** 单条复核问题。 */
export interface ReceiptProblem {
  readonly code: ReceiptProblemCode;
  readonly seq: number;
  readonly detail: string;
}
