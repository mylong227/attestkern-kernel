
import type { CacheHitStats } from "./cacheHitRateCollector/cacheHitStats.ts";
export type { CacheHitStats } from "./cacheHitRateCollector/cacheHitStats.ts";

import type { Counter } from "./cacheHitRateCollector/counter.ts";

/**
 * 每个仓库地图引擎独立汇总语料索引、语义索引和查询结果缓存的命中率。
 */
export class CacheHitRateCollector {
  /** 缓存名 -> 累加槽。 */
  private readonly counters = new Map<string, Counter>();

  /**
   * 上报一次缓存查询的命中结果。
   * @param name 缓存名（建议用类名，便于与代码对账）。
   * @param hit 本次是否命中。
   * @returns 无返回值。
   */
  public record(name: string, hit: boolean): void {
    const slot = this.counters.get(name) ?? { hits: 0, misses: 0 };
    if (hit) {
      slot.hits += 1;
    } else {
      slot.misses += 1;
    }
    this.counters.set(name, slot);
  }

  /**
   * 快照：按缓存名给出命中/未命中/样本数/命中率。
   * @returns 缓存名到样本的对象（按名排序，便于稳定比对）。
   */
  public snapshot(): Record<string, CacheHitStats> {
    const out: Record<string, CacheHitStats> = {};
    const names = [...this.counters.keys()].sort((a, b) => a.localeCompare(b));
    for (const name of names) {
      const slot = this.counters.get(name);
      if (slot === undefined) continue;
      const samples = slot.hits + slot.misses;
      out[name] = {
        hits: slot.hits,
        misses: slot.misses,
        samples,
        hitRate: samples === 0 ? 0 : slot.hits / samples,
      };
    }
    return out;
  }

  /**
   * 清空全部计数（测试与「按会话统计」场景用）。
   * @returns 无返回值。
   */
  public reset(): void {
    this.counters.clear();
  }
}
