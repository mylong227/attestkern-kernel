import { type CacheMissCause } from "../cacheMissAttributionAnalyst.ts";

/** 观测器输入：与会话缓存统计结构兼容（只读这 4 个数）。 */
export interface CacheHitRateSample {
  /** 参与统计的输入 token 总数。 */
  readonly promptTokens: number;
  /** 其中命中缓存的 token 数。 */
  readonly cachedPromptTokens: number;
  /** 上报了缓存字段的调用次数。 */
  readonly calls: number;
  /** 平均命中率（0–100，一位小数）；无上报调用时缺省。 */
  readonly hitRate?: number | undefined;
  /**
   * 可选分因信号（2026-10-11「缓存命中率分因」）：给出时才做归因，缺省不猜。
   * 见 {@link CacheMissAttributionAnalyst.attribute}——`cachedPromptTokens` 为 `undefined`
   * 时判 `not-reported`（"没读数"≠"没命中"）。
   */
  readonly cachedPromptTokensReported?: number | undefined;
  /** 相邻请求公共前缀占比（0–1）；缺省＝未知。 */
  readonly prefixReuseRatio?: number | undefined;
  /** 距上次请求间隔（毫秒）；缺省＝未知。 */
  readonly gapMs?: number | undefined;
  /** provider 缓存 TTL（毫秒）；缺省取分因器的默认值。 */
  readonly ttlMs?: number | undefined;
  /**
   * 调用方**已算好**的分因（2026-10-15）。
   *
   * 为什么允许透传：容量面板与服务日志必须给出**同一句**结论。面板侧手上有
   * 「最近一次上报调用自己的 token + 前缀复用率 + 间隔」这些逐条信号，而观测器只拿得到会话聚合数字
   * ——若两边各自归因，同一场会话会出现两个不同的 `cause`。给了就用它，没给才按下面的原始数字自行归因。
   */
  readonly attribution?: { readonly cause: CacheMissCause; readonly reason: string } | undefined;
}
