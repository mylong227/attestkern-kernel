/**
 * 回执信封契约：`{ payload, signature, anchors }` 三键信封（对齐草案信封形态）。
 *
 * 诚实语义（继承 provenanceIssuer 的纪律，见 AUDIT §4.6）：
 *  - **不得自称已验证**：无信任根时 `signature` 为 `null`（不是编一个假签名），
 *    复核方读到 `null` 输出 `signatureChecked: false`——「没查」绝不说成「查过」；
 *  - **不得缺少锚定而报合规**：无 anchor 时 `anchors` 为空数组，复核器把该回执
 *    判为 `anchored:false`，不满足合规档（合规档要求锚定必填）。
 */
import type { ReceiptSignature } from "./actionReceipt/receiptSignature.ts";
import type { ReceiptPayload } from './receiptPayload.ts';
export type { ReceiptAnchor } from "./actionReceipt/receiptAnchor.ts";
export type { ReceiptSignature } from "./actionReceipt/receiptSignature.ts";

import type { ReceiptAnchor } from "./actionReceipt/receiptAnchor.ts";

/** 回执信封。 */
export interface ActionReceipt {
  readonly payload: ReceiptPayload;
  /** 有信任根（注入了 signer）才非 null；null = 未签名（如实）。 */
  readonly signature: ReceiptSignature | null;
  /** 可为空：无锚定服务时为空数组（如实），复核判 anchored:false。 */
  readonly anchors: readonly ReceiptAnchor[];
}
