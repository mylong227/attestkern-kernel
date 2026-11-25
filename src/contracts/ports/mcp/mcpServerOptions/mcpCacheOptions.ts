
/**
 * @beta
 * 可缓存结果的 TTL/缓存范围配置（2026-07-28 CacheableResult）。
 *
 * 默认值刻意保守：列表类 60s、`resources/read` 30s、`server/discover` 5min；
 * 全部为 `private`（MCP 内容通常随授权上下文变化，默认不跨授权上下文共享）。
 */
export interface McpCacheOptions {
  /** 未按方法覆盖时的 TTL（毫秒，默认 60000）。 */
  readonly ttlMs?: number | undefined;
  /** 未按方法覆盖时的缓存范围（默认 `private`）。 */
  readonly cacheScope?: 'public' | 'private' | undefined;
  /** 按方法覆盖：键为 MCP 方法名（如 `tools/list`）。 */
  readonly perMethod?: Readonly<
    Record<
      string,
      {
        readonly ttlMs?: number | undefined;
        readonly cacheScope?: 'public' | 'private' | undefined;
      }
    >
  >;
}
