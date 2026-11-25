
/** 缓存选项。 */
export interface EmbeddingCacheOptions {
  /** 最多保留的条目数（缺省 {@link EmbeddingContentCache.DEFAULT_MAX_ENTRIES}）。 */
  readonly maxEntries?: number;
}
