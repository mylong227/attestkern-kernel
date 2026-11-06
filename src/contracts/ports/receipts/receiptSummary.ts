/**
 * 回执链可信摘要（M10）：把「链尾状态」变成可签发、可带外传播的承诺。
 *
 * ## 为什么需要
 *
 * 线性哈希链只能检出**中间**篡改：每条回执由下一条的 `previousReceiptHash` 绑定，
 * 但尾条没有后继——改尾条或删尾条后链本身仍然自洽（离线复核 `ok:true`）。
 * 要检出尾截断/尾篡改，必须把「应有几条 + 尾哈希」从链外钉住。
 *
 * 本类型就是那个带外承诺：签发方用与回执相同的 Ed25519 密钥对摘要签名，收证方把
 * `{summary, signature}` 交给 `verifyAuditPack(pack, trustStore, signedSummary)`，
 * 校验签名（信任根按 kid 查公钥）并比对条数/尾哈希。
 */
import type { ReceiptSignature } from './actionReceipt.ts';

/** 链尾摘要（确定性；同一链状态恒同字节）。 */
export interface ReceiptChainSummary {
  /** 链身份（单 issuer 单链）。 */
  readonly issuerId: string;
  /** 回执总条数（空链为 0）。 */
  readonly receiptCount: number;
  /** 尾条 payloadHash（空链为 64 个 '0'）。 */
  readonly tailHash: string;
}

/** 已签名的链尾摘要（对 `JCS(summary)` 字节签名）。 */
export interface SignedReceiptSummary {
  readonly summary: ReceiptChainSummary;
  readonly signature: ReceiptSignature;
}
