
/** 构造选项。 */
export interface FairSessionSchedulerOptions {
  /** 全局并发上限（≥1 的整数）。 */
  readonly limit: number;
  /** 会话权重（缺省 1；内部钳制到 [0.1, 10]，避免一个超大权重饿死其他会话）。 */
  readonly weightOf?: ((sessionId: string) => number) | undefined;
  /** 单会话最多排队多少个（缺省 64）；超出即拒绝（不无限占内存）。 */
  readonly maxQueuePerSession?: number | undefined;
  /** 全局最多排队多少个（缺省 256）。 */
  readonly maxQueueTotal?: number | undefined;
}
