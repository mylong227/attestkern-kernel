
/** 缓存统计。 */
export interface EmbeddingCacheStats {
  /** 命中次数（复用既有向量，未调用内层端口）。 */
  readonly hits: number;
  /** 未命中次数（必须调用内层端口）。 */
  readonly misses: number;
  /** 当前条目数。 */
  readonly entries: number;
}
