
/**
 * 可信摘要（可选）：调用方从**带外可信通道**拿到的包级承诺。
 *
 * 为什么需要：线性哈希链只能检出「中间」篡改——每条回执由**下一条**的
 * `previousReceiptHash` 绑定；尾条被改或尾条被删，链本身仍然自洽（2026-11-06 压测复现：
 * 3 条包改尾条 / 删尾条均 `ok:true`）。要检出尾截断，必须把「应有几条 + 尾哈希」
 * 从链外钉住（例如随审计包一起签发的清单、锚定令牌或发布公告）。
 */
export interface AuditPackExpectation {
  /** 期望的 issuer（可选；给出时与包内 issuerId 比对）。 */
  readonly issuerId?: string | undefined;
  /** 期望的回执条数（含创世）。 */
  readonly receiptCount: number;
  /** 期望的尾条 payloadHash（空包为 64 个 '0'）。 */
  readonly tailHash: string;
}
