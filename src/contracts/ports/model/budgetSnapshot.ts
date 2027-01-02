import type { ModelAttemptRecord } from './modelAttemptRecord.ts';
import type { ModelUsageSummary } from './modelUsageSummary.ts';

/**
 * @beta
 * 预算快照（供 budget_status 工具与事件上报）。
 *
 * 原定义于 `adapters/model/costBudget.ts`，随 `CostBudgetPort` 一同外迁至 ports 层，
 * 使预算端口契约不再依赖 adapters 具体实现。
 */
export interface BudgetSnapshot {
  /** 硬预算上限（USD）。 */
  readonly limitUsd: number;
  /** 已累计花费（USD）。 */
  readonly spentUsd: number;
  /** 剩余额度（USD，下限 0）。 */
  readonly remainingUsd: number;
  /** 累计输入 token 数（含命中缓存的 prompt token）。 */
  readonly totalPromptTokens: number;
  /** 累计输出 token 数。 */
  readonly totalCompletionTokens: number;
  /** 累计命中「提示缓存」的 prompt token 数（P5；只统计已上报命中量的调用）。 */
  readonly cachedPromptTokens: number;
  /** 因缓存折抵而少记的花费（USD，P5；未提供缓存价时为 0）。 */
  readonly savedUsd: number;
  /** 软阈值金额（USD）= `softRatio × limitUsd`。 */
  readonly softLimitUsd: number;
  /** 是否已越过软阈值（P5）。 */
  readonly softExceeded: boolean;
  /** 是否已越过硬预算（熔断标记）。 */
  readonly exceeded: boolean;
  /** 是否建议降级（P5）= 已越软阈值但尚未硬熔断。 */
  readonly degradeSuggested: boolean;
  /**
   * 本次记账里**未命中价目表**、按兜底价估算过的模型名（升序去重；空数组 = 全部命中价目表）。
   *
   * 判读方式：非空即表示 `spentUsd` 的**单价部分不可信**——兜底价（1.0/3.0，USD/百万 token）
   * 与真实单价可差数倍，且方向不定（高端档偏低 ⇒ 硬预算熔断过晚；廉价档偏高 ⇒ 熔断过早）。
   * 本字段不是"出错"，而是把"估算基于兜底价"这件事**从无声变成可见**：调用方应据此把
   * 成本数字标注为估算，或在关键场景补上真实价目（`routePricing` 的用户自定义表）。
   */
  readonly unpricedModels: readonly string[];
  /**
   * 本次记账里 **usage 不可计量**（计数字段缺失 / null / NaN / 负数）的模型名，升序去重
   * （2026-11-08 审计 P0-3）。
   *
   * 表示曾收到缺失或需要估算的用量。未结算的请求另见 pendingUsage。
   */
  readonly unmeasuredModels?: readonly string[];
  /** 硬预算中缺少用量或单价的请求。reservedUsd 为已计估算之外的保留额，null 表示无法证明上界。 */
  readonly pendingUsage?: readonly {
    readonly attemptId: string;
    readonly model: string;
    readonly reservedUsd: number | null;
    readonly priceSource: 'exact' | 'prefix' | 'fallback';
    /** 记账时生效的价目表版本（EX-02）：账单核对时据此发现价目漂移与计费单位冲突。 */
    readonly priceVersion: string;
  }[];
  /**
   * 生效价目表的内容版本（EX-02）：对「合并价目表 + 兜底价」做规范化序列化后取 SHA-256 前 12 位。
   * 同一进程内同一配置恒定；改价目（含改兜底价）即换版本——费用轨迹与待核对凭据都携带它，
   * 使「价格版本漂移」「计费单位冲突」在对账时可被发现而不是无声混算。
   */
  readonly priceVersion: string;
  /**
   * 按模型汇总的用量与费用（EX-02）。只列**有过记账**的模型，按模型名升序；无记账为空数组。
   *
   * `verifiedCostUsd`：端点回传了可计量用量且命中价目表（或凭账单核对）的费用，可作为已核数字；
   * `estimatedCostUsd`：本地估算用量或兜底单价折算的费用（含已派发未核对凭据的临时记账），
   * 只能当参考。两者之和 = `spentUsd`。
   */
  readonly usageByModel: readonly ModelUsageSummary[];
  /**
   * 最近若干次模型调用的费用轨迹（EX-02，有界，新在后排；无调用为空数组）。四种轨迹：
   * `completed` 单次成功且费用已结算；`dispatched-incomplete` 已派发未收齐（失败/中断，
   * 已知用量已挂账）；`pending-reconcile` 响应已收齐但真实费用待核对；`not-dispatched`
   * 校验未通过、请求未发出。只保存脱敏标识与计数字段，不含提示内容与端点地址。
   */
  readonly attempts: readonly ModelAttemptRecord[];
}
