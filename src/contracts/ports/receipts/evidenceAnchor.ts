/** 证据信封的外部锚（可离线复核的透明日志 / 时间戳证明）。 */
export interface EvidenceAnchor {
  /** 锚类型：RFC3161 时间戳 / Rekor 透明日志 / OpenTimestamps。 */
  readonly kind: 'rfc3161' | 'rekor' | 'ots';
  /** 原始证明（inclusion proof / 令牌，十六进制或 base64 字符串）。 */
  readonly value: string;
  /** 锚定时刻（ISO 8601）。 */
  readonly anchoredAt: string;
}
