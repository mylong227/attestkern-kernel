import type { ContextCacheReadout, ContextCacheReadoutTotals } from '../../contracts/ports/composition/contextCacheReadout.ts';
import type { ContextCacheReadoutStore } from '../../contracts/ports/composition/contextCacheReadout/contextCacheReadoutStore.ts';

/**
 * 上下文缓存读数台账（M64）：内核级**单槽最新值 + 累计面**（`Agent` 回合收尾写、
 * `KernelSentinel` context 分区读、`CacheHitRateWatch` 活判定取累计样本）。
 *
 * 为什么只留最新：哨兵是「当前健康」的观测面，不是历史序列——历史面是事件流
 * （usage/model 事件已逐步落盘，M8 起即一等公民）；双份历史是冗余（本仓「无冗余」纪律）。
 * 累计面（M65）只存 Σ 三个数：Σ/Σ 口径与容量统计服务一致，不做逐条历史。
 */
export class ContextCacheReadoutLedger implements ContextCacheReadoutStore {
  /** 最新读数（单槽；覆盖式）。 */
  private latestReadout: ContextCacheReadout | undefined;
  /** 累计面（只累计带 promptTokens 的读数；Σ 口径）。 */
  private totalsSnapshot: ContextCacheReadoutTotals | undefined;

  /** 纯实例类（有状态），无静态成员。 */
  public constructor() {}

  /**
   * 记录一次读数（覆盖式 + 累计；浅拷贝入账，不持有调用方对象引用）。
   *
   * 累计口径（review-r6 P1-1）：只累计**同时上报** promptTokens 与 cachedPromptTokens
   * 的读数——「端点未上报缓存字段」不得按 0 命中混入 Σ，否则部分上报端点的命中率被
   * 系统性稀释 ⇒ 假坍塌告警（`CacheHitRateWatch` 保守口径第 1 条同源）。
   * @param readout 读数。
   * @returns 无返回值。
   */
  public record(readout: ContextCacheReadout): void {
    this.latestReadout = { ...readout };
    if (readout.promptTokens !== undefined && readout.cachedPromptTokens !== undefined) {
      const previous = this.totalsSnapshot;
      this.totalsSnapshot = {
        promptTokens: (previous?.promptTokens ?? 0) + readout.promptTokens,
        cachedPromptTokens: (previous?.cachedPromptTokens ?? 0) + readout.cachedPromptTokens,
        calls: (previous?.calls ?? 0) + 1,
      };
    }
  }

  /**
   * 最近一次读数。
   * @returns 读数；从未记录为 undefined。
   */
  public latest(): ContextCacheReadout | undefined {
    return this.latestReadout;
  }

  /**
   * 累计面（Σ 口径；`CacheHitRateWatch` 活判定样本源）。
   * @returns 累计；从未记录带 token 的读数为 undefined。
   */
  public totals(): ContextCacheReadoutTotals | undefined {
    return this.totalsSnapshot === undefined ? undefined : { ...this.totalsSnapshot };
  }
}
