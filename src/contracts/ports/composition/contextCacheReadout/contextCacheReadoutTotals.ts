
/** 累计面（Σ 口径；与容量统计服务的 Σ cached / Σ prompt 同源）。 */
export interface ContextCacheReadoutTotals {
  /** Σ prompt token（只累计上报了的读数）。 */
  readonly promptTokens: number;
  /** Σ 缓存命中 token。 */
  readonly cachedPromptTokens: number;
  /** 同时上报了 promptTokens 与 cachedPromptTokens 的读数次数（`CacheHitRateWatch` 的 calls 口径——"未上报"≠"0 命中"）。 */
  readonly calls: number;
}
