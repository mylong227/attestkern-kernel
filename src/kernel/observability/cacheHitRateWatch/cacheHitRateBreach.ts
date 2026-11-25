import { type CacheMissCause } from "../cacheMissAttributionAnalyst.ts";

/** 坍塌判定的结果（用于日志与单测断言，不做业务分支）。 */
export interface CacheHitRateBreach {
  /** 本次判定用的实测命中率（0–100）。 */
  readonly hitRate: number;
  /** 参与统计的输入 token 总数。 */
  readonly promptTokens: number;
  /** 命中 token 数（已钳制）。 */
  readonly cachedPromptTokens: number;
  /** 上报了缓存字段的调用次数。 */
  readonly calls: number;
  /** 生效阈值（0–100）。 */
  readonly threshold: number;
  /** 可直接作日志字段的事件名。 */
  readonly event: string;
  /** 未命中分因（2026-10-11）：把"0%"变成可行动结论；无信号时按 `cachedPromptTokens` 推断。 */
  readonly cause: CacheMissCause;
  /** 分因的一句话理由（含具体数字）。 */
  readonly reason: string;
}
