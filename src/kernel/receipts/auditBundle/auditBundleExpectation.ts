
/**
 * 带外承诺（可选）：复核方从**包外可信通道**拿到的承诺值。
 *
 * 为什么需要（2026-11-08 审计 P1）：`AuditBundle` 内的证书与回执链都是包内自洽计算的结果，
 * 攻击者截断事件/回执后**重算证书字段**即可得到一份新的自洽包，结构复核无从发现。
 * 只有把「应有几条回执 / 尾哈希 / 各会话事件条数」从包外钉住，才能检出截断与整体重写。
 *
 * 未提供时仍做结构复核（不强制），但结论会带 `COMMITMENT_UNVERIFIED` 且
 * `signatureChecked:false`——ok:true 只表示「结构自洽」，不表示「未被篡改」。
 */
export interface AuditBundleExpectation {
  /** 期望的全局回执链条数（含创世；包内无全局链时为 0）。 */
  readonly receiptCount?: number | undefined;
  /** 期望的全局回执链尾条 payloadHash（空链为 64 个 '0'）。 */
  readonly tailHash?: string | undefined;
  /** 期望的各会话事件条数（会话集合必须与包内一致，逐会话比对）。 */
  readonly sessionEventCounts?: Readonly<Record<string, number>> | undefined;
}
