
import type { ReceiptAction } from "./receiptPayload/receiptAction.ts";
export type { ReceiptAction } from "./receiptPayload/receiptAction.ts";

/** 回执载荷：链式哈希的**输入**（payloadHash = SHA256(utf8(JCS(payload)))）。 */
export interface ReceiptPayload {
  /** 链内唯一 id（uuid）。 */
  readonly receiptId: string;
  /** 签发方身份（单 issuer 单链——同一 issuerId 不得出现分叉）。 */
  readonly issuerId: string;
  /** 会话 id（审计包按会话组织）。 */
  readonly sessionId: string;
  /** 链内序号，从 1 单调递增，无空洞。 */
  readonly seq: number;
  /** ISO 8601 时间戳（签发时刻）。 */
  readonly timestamp: string;
  /** 前驱载荷的 SHA-256 hex；创世回执 = 64 个 '0'（全零创世，对齐草案）。 */
  readonly previousReceiptHash: string;
  /** 动作本体。 */
  readonly action: ReceiptAction;
  /** 保留期截止（ISO 8601；缺省 = 调用方未承诺保留期）。 */
  readonly retentionUntil?: string | undefined;
  /** 跨 agent 委托绑定（envelope_hash 指向对方审计信封；缺省 = 未绑定）。 */
  readonly counterpartyBinding?: { readonly envelopeHash: string } | undefined;
}
