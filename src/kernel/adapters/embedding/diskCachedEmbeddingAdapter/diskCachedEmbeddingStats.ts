
/** 缓存键与向量的查看统计（观测用）。 */
export interface DiskCachedEmbeddingStats {
  /** 命中条数。 */
  readonly hits: number;
  /** 未命中（回源编码）条数。 */
  readonly misses: number;
  /** 已缓存条数。 */
  readonly entries: number;
  /** 自上次落盘以来新增的脏条目数。 */
  readonly pending: number;
  /** 是否处于落盘模式（false = 纯内存）。 */
  readonly persistent: boolean;
}
