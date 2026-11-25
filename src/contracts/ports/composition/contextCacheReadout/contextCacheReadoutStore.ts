import type { ContextCacheReadout } from "../contextCacheReadout.ts";
import type { ContextCacheReadoutTotals } from "./contextCacheReadoutTotals.ts";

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
