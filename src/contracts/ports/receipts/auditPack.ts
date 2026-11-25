/**
 * 审计包契约（M5 立信）：签发方导出、第三方离线复核的**唯一交换格式**。
 *
 * 复核纪律（m5-anchor-honest / m5-offline-verify）：
 *  - 复核**零出网**：验签用包内/调用方提供的信任根；RFC 3161 锚定由
 *    `Rfc3161Verifier` 解析 TimeStampResp/TSTInfo/CMS 并重算 imprint，调用方给 TSA
 *    信任输入时再验 CMS 签名（不给 ⇒ `ANCHOR_UNTRUSTED`，绝不判 `anchored`）；
 *  - 查无依据 → `unproven` + 原因码，不静默丢弃；
 *  - 无信任根 → `signatureChecked:false`，绝不把「没查」说成「查过」。
 */
import type { ActionReceipt } from './actionReceipt.ts';

/** 审计包：一个 issuer 的一段线性链。 */
export interface AuditPack {
  readonly issuerId: string;
  readonly exportedAt: string;
  /** 链序回执（不得乱序/缺号——复核器会核对 seq 连续与前驱哈希）。 */
  readonly receipts: readonly ActionReceipt[];
}
export type { AnchorVerificationStatus } from "./auditPack/anchorVerificationStatus.ts";
export type { AuditPackExpectation } from "./auditPack/auditPackExpectation.ts";
export type { AuditPackVerdict } from "./auditPack/auditPackVerdict.ts";
export type { ReceiptProblem } from "./auditPack/receiptProblem.ts";
export type { ReceiptProblemCode } from "./auditPack/receiptProblemCode.ts";
export type { ReceiptVerdict } from "./auditPack/receiptVerdict.ts";
