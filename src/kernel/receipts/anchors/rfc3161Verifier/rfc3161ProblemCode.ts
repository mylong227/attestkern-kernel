import type { ReceiptProblemCode } from "../../../../contracts/ports/receipts/auditPack.ts";

/** 验证器问题码（与审计包问题码同一套机读口径）。 */
export type Rfc3161ProblemCode = Extract<
  ReceiptProblemCode,
  | 'ANCHOR_MALFORMED'
  | 'ANCHOR_IMPRINT_MISMATCH'
  | 'ANCHOR_SIGNATURE_INVALID'
  | 'ANCHOR_UNTRUSTED'
  | 'ANCHOR_UNSUPPORTED_HASH'
  | 'ANCHOR_NONCE_MISMATCH'
  | 'ANCHOR_TIME_INVALID'
  | 'ANCHOR_REVOKED'
>;
