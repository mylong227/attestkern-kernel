
/**
 * @beta
 * 可缓存结果字段（2026-07-28 CacheableResult）。
 */
export interface McpCacheableResult {
  /** 新鲜度提示（毫秒；0 表示立即过期）。 */
  readonly ttlMs: number;
  /** 缓存范围：`public` 可跨授权上下文共享；`private` 只能在同一授权上下文内复用。 */
  readonly cacheScope: 'public' | 'private';
}
