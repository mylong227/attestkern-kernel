
/** 分因所需的信号（全部来自既有观测面，本模块不采集）。 */
export interface CacheMissSignals {
  /** 端点上报的缓存命中 token 数；**undefined = 端点没上报**（与"上报了 0"不同）。 */
  readonly cachedPromptTokens?: number | undefined;
  /** 本次请求的输入 token 数（分母；≤0 时无法谈命中率）。 */
  readonly promptTokens: number;
  /** 与上一次请求的公共前缀占比（0–1，来自 `PrefixStability.prefixReuse`）；缺省＝未知。 */
  readonly prefixReuseRatio?: number | undefined;
  /** 距上一次请求的间隔（毫秒）；缺省＝未知。 */
  readonly gapMs?: number | undefined;
  /** provider 的缓存 TTL（毫秒）；缺省取 {@link CacheMissAttributionAnalyst.DEFAULT_PROMPT_CACHE_TTL_MS}。 */
  readonly ttlMs?: number | undefined;
  /** 本会话此前是否已有请求；缺省按下 `gapMs`/`prefixReuseRatio` 是否存在推断。 */
  readonly hasPreviousRequest?: boolean | undefined;
  /**
   * 本会话内**上报了缓存字段**的调用次数（0 = 一次都没有；含"尚无模型调用"）。
   *
   * 为什么需要它：`cachedPromptTokens` 缺省时，会话面板原先只能说"端点未上报缓存字段"，
   * 而"还没跑过任何模型调用"与"跑过了但端点不给字段"是两件事（前者什么都不用做）。
   * 缺省＝未知（沿用旧文案）。
   */
  readonly reportedCalls?: number | undefined;
}
