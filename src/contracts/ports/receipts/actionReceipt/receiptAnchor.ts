
/** 外部时间戳锚定。 */
export interface ReceiptAnchor {
  /** RFC 3161 TSA 令牌或 OpenTimestamps 收据。 */
  readonly kind: 'rfc3161' | 'ots';
  /** 锚定时刻（ISO 8601，TSA 响应到达时间）。 */
  readonly anchoredAt: string;
  /** 原始令牌（base64；离线复核时本地校验令牌内嵌哈希）。 */
  readonly token: string;
  /**
   * TSA 请求 nonce（hex；2026-11-12 M52 起新锚携带）。复核器据此回验令牌内嵌 nonce
   * ——请求/响应绑定闭环（防旧令牌重放/替换）。旧锚缺省：复核跳过并如实标记。
   */
  readonly nonce?: string | undefined;
}
