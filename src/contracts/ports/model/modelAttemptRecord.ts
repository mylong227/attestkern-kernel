/**
 * 单次模型调用的费用轨迹（EX-02，见 `BudgetSnapshot.attempts`）。
 */
export interface ModelAttemptRecord {
  /** 尝试标识（同一预算账本内唯一；与待核对凭据的 attemptId 同源）。 */
  readonly attemptId: string;
  /** 计费模型标识。 */
  readonly model: string;
  /** 记账时生效的价目表版本。 */
  readonly priceVersion: string;
  /** 轨迹：请求未发 / 已发未收齐 / 已完成 / 费用待核。 */
  readonly outcome: 'not-dispatched' | 'dispatched-incomplete' | 'completed' | 'pending-reconcile';
  /** 用量来源：端点回传 / 本地估算 / 无读数。 */
  readonly usageClass: 'reported' | 'estimated' | 'unknown';
  /** 本次尝试的输入 token 数（无读数为 0）。 */
  readonly promptTokens: number;
  /** 本次尝试的输出 token 数（无读数为 0）。 */
  readonly completionTokens: number;
  /**
   * 本次尝试已记账的费用（USD）。无读数或请求未发为 0——0 不代表免费，
   * 真实费用是否未知以 `usageClass` 为准（`unknown` = 无读数，`estimated` = 估算值）。
   */
  readonly costUsd: number;
}
