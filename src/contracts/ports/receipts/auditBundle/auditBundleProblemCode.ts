
/** 审计包复核问题码。 */
export type AuditBundleProblemCode =
  | 'MALFORMED_BUNDLE'
  /** 空包（sessions 为空）：空真值不得判 ok（2026-11-08 审计 P1）。 */
  | 'EMPTY_BUNDLE'
  | 'DUPLICATE_SESSION'
  | 'SESSION_MISMATCH'
  | 'CERTIFICATE_INVALID'
  | 'RECEIPTS_INVALID'
  | 'RECEIPT_BINDING_MISMATCH'
  | 'GRAPH_INVALID'
  /** 严格证据策略要求证据信封，但审计包未携带。 */
  | 'EVIDENCE_MISSING'
  | 'EVIDENCE_INVALID'
  | 'SIGNATURE_INVALID'
  | 'UNPROVEN_ORIGIN'
  /**
   * 未提供（或无法核对）带外承诺——只完成结构自洽复核（非结构层，不翻 ok）。
   *
   * 2026-11-08 审计 P1：没有签名/带外承诺时，「截断事件+回执再重算证书」可以自洽通过；
   * 复核结论必须显式声明这一点，而不是让 ok:true 被读成「完好未被篡改」。
   */
  | 'COMMITMENT_UNVERIFIED'
  /** 调用方给出的带外承诺（条数/尾哈希/事件条数）与实际不符——检出截断/改写（结构层）。 */
  | 'COMMITMENT_MISMATCH';
