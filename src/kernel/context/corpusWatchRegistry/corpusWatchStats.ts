
/** IO/变更观测计数。 */
export interface CorpusWatchStats {
  /** stat 快速复用次数。 */
  readonly statReuses: number;
  /** 全量内容哈希次数。 */
  readonly fullHashes: number;
  /** 只复核变更路径即判定未变、跳过全量哈希的次数。 */
  readonly pathReuses: number;
  /** watcher 不可用/出错的回落次数。 */
  readonly watcherFallbacks: number;
}
