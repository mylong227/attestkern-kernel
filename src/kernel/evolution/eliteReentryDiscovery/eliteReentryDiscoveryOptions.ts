import type { DiscoveryEngine } from "../../../contracts/ports/runtime/evolution.ts";

/** 精英重入发现引擎选项。 */
export interface EliteReentryDiscoveryOptions {
  /** 内层发现引擎（twist 组合；重入者吐尽后的预算去向）。 */
  readonly inner: DiscoveryEngine;
  /** 每轮最多吐出的重入候选数（默认 4）。 */
  readonly maxReentryPerCycle?: number | undefined;
  /** 重入队列硬上限（默认 128；超限丢弃最新者）。 */
  readonly maxQueue?: number | undefined;
}
