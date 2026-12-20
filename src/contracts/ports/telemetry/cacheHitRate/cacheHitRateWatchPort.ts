import type { CacheHitRateBreach } from './cacheHitRateBreach.ts';
import type { CacheHitRateSample } from './cacheHitRateSample.ts';

/**
 * 缓存命中率坍塌观测端口（阶段4-d-7，ADR-007）。
 *
 * 观测器由组合根按生效阈值构造并注入；core 只认本端口，不现场 `new` 具体实现
 * （实现依赖 KernelEnv 与 logger，属组合根装配责任）。缺注入即关闭观测——与
 * 「门限未配置」同语义，零行为变更。
 */
export interface CacheHitRateWatchPort {
  /**
   * 判定并在坍塌时发 warn 级结构化日志（只观察不阻断）。
   * @param sample 本次会话的缓存统计。
   * @returns 判定详情（未坍塌时为 undefined）。
   */
  inspect(sample: CacheHitRateSample): CacheHitRateBreach | undefined;
}
