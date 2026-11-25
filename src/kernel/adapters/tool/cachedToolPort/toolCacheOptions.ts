
/**
 * 确定性读缓存配置（M56）。
 */
export interface ToolCacheOptions {
  /** 缓存条目上限（LRU 淘汰；必须 ≥ 1 的整数，否则构造即 RangeError）。 */
  readonly maxEntries?: number | undefined;
  /**
   * 可缓存工具白名单（默认读族：read_file / glob / grep / list_dir）。
   * 白名单外的工具永不缓存（写族/副作用族不进）。
   */
  readonly cacheableTools?: readonly string[] | undefined;
}
