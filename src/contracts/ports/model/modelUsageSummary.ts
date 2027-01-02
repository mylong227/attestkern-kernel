/**
 * 按模型汇总的用量与费用（EX-02，见 `BudgetSnapshot.usageByModel`）。
 */
export interface ModelUsageSummary {
  /** 模型标识（记账所用计费名）。 */
  readonly model: string;
  /** 累计输入 token 数（含命中缓存与缓存写入）。 */
  readonly promptTokens: number;
  /** 累计输出 token 数。 */
  readonly completionTokens: number;
  /** 累计命中「提示缓存」的 prompt token 数（未上报为 0）。 */
  readonly cachedPromptTokens: number;
  /** 累计缓存写入 prompt token 数（未上报为 0）。 */
  readonly cacheWritePromptTokens: number;
  /** 已核费用（USD）：端点回传可计量用量且命中价目表，或经账单核对。 */
  readonly verifiedCostUsd: number;
  /** 估算费用（USD）：本地估算用量或兜底单价折算，含未核对凭据的临时记账。 */
  readonly estimatedCostUsd: number;
}
