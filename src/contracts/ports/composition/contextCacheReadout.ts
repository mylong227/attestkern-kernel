/**
 * 上下文缓存读数（M64）——prompt cache 一等公民的内核级观测面。
 *
 * 口径单一真源：每步的 `usage`（含 `cachedPromptTokens`，`PromptCacheUsageReader` 读出）
 * 与 `ModelContextSnapshot.prefixReuseRatio` 已随 model 事件落日志（事件流面 M8 起即一等）；
 * 本契约只补**内核级**的「最近一次观测」读数——`KernelSentinel` context 分区据此呈现
 * 「provider 前缀缓存到底命中得怎么样」（absent ≠ degraded：没有观测不是病）。
 */
/** 一次上下文缓存读数（M88 起逐步入账：每步完成后由 `TurnRunner` 捕获、`Agent` 收尾统一冲账）。 */
export interface ContextCacheReadout {
  /** 记录时刻（Date.now()）。 */
  readonly recordedAtMs: number;
  /** 本步前缀复用率（`ModelContextSnapshot.prefixReuseRatio`；0–1，未测为 undefined）。 */
  readonly prefixReuseRatio?: number | undefined;
  /** 本步 tools 前缀复用率（M88；provider 前缀以 tools 开头，未测为 undefined）。 */
  readonly toolsPrefixReuseRatio?: number | undefined;
  /** 本步 prompt token（分母；端点未上报为 undefined）。 */
  readonly promptTokens?: number | undefined;
  /** 本步 provider 缓存命中 token（分子；字段缺失 ≠ 0——语义见 `PromptCacheUsageReader`）。 */
  readonly cachedPromptTokens?: number | undefined;
  /**
   * 距上一条请求完成的间隔（毫秒；M88 分因面）：`CacheMissAttributionAnalyst` 的
   * `ttl-expired` 判定此前因无生产者而恒不可归因。首条请求为 undefined（无基准）。
   */
  readonly gapMs?: number | undefined;
}

/** 上下文缓存读数存放端口（内核级单槽最新值 + 累计面；`Agent` 写、`KernelSentinel` 读）。 */
export interface ContextCacheReadoutStore {
  /** 记录一次读数（覆盖式：只保留最新；累计面只累计带 token 读数的记录）。 */
  record(readout: ContextCacheReadout): void;
  /** 最近一次读数；从未记录为 undefined。 */
  latest(): ContextCacheReadout | undefined;
  /**
   * 累计面（M65）：带 token 读数的 Σ prompt / Σ cached / 次数——`CacheHitRateWatch`
   * 活判定的样本源（Σ/Σ 口径与容量统计服务一致）。从未记录带 token 的读数为 undefined。
   */
  totals(): ContextCacheReadoutTotals | undefined;
}

/** 累计面（Σ 口径；与容量统计服务的 Σ cached / Σ prompt 同源）。 */
export interface ContextCacheReadoutTotals {
  /** Σ prompt token（只累计上报了的读数）。 */
  readonly promptTokens: number;
  /** Σ 缓存命中 token。 */
  readonly cachedPromptTokens: number;
  /** 同时上报了 promptTokens 与 cachedPromptTokens 的读数次数（`CacheHitRateWatch` 的 calls 口径——"未上报"≠"0 命中"）。 */
  readonly calls: number;
}
