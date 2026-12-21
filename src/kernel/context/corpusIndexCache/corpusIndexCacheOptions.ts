/** 语料索引默认复核间隔，兼容未配置 TTL 的宿主。 */
export const DEFAULT_TTL_MS = 30_000;

/** 构造选项。 */
export interface CorpusIndexCacheOptions {
  /** 最多缓存的工作区数量；缺省 2（2026-10-23 从 4 收紧）。 */
  readonly maxEntries?: number;
  /** 估算堆占用总预算（字节）；缺省 256 MiB。单条超预算时至少保留该条。 */
  readonly maxBytes?: number;
  /** 空闲淘汰时长（毫秒）；缺省 10 分钟，`0` = 关闭空闲淘汰。 */
  readonly idleMs?: number;
  /** 显式 TTL（毫秒），优先于运行实例的启动快照。 */
  readonly ttlMs?: number;
  /** 是否启用 `fs.watch` 变更信号（缺省 true；不支持递归 watch 的平台自动回落全量哈希）。 */
  readonly watch?: boolean;
  /** 驱逐回调：某 root 被 LRU 淘汰时调用，供外部同步失效关联缓存。 */
  readonly onEvict?: (root: string) => void;
  /** 命中率上报回调：每次查询判定后调用（缺省即不统计，行为与接入前完全一致）。 */
  readonly onSample?: (hit: boolean) => void;
}
