/** 时间窗计量（R5，METR 口径移植）——纯函数。 */
import type { TimeHorizonReport } from './timeHorizonReport.ts';
import type { TimeHorizonBucket } from './timeHorizonBucket.ts';
import type { TimeHorizonSample } from './timeHorizonSample.ts';
/** 按人类时长分组累计成功率，返回 50%/80% 的最后达标时长；未标注样本不计量。 */
export class TimeHorizonMeter {
  // 纯静态类：禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 统计时间窗（overall + byTier）。
   * @param samples 全部样本（成功与否已判定）。
   * @returns 报告；无标注样本时各档 samples=0、阈值 undefined。
   */
  public static measure(samples: readonly TimeHorizonSample[]): TimeHorizonReport {
    const overall = TimeHorizonMeter.bucketOf(samples);
    const byTier: Record<'L1' | 'L2' | 'L3', TimeHorizonBucket> = {
      L1: TimeHorizonMeter.bucketOf(samples.filter((s) => s.spec.tier === 'L1')),
      L2: TimeHorizonMeter.bucketOf(samples.filter((s) => s.spec.tier === 'L2')),
      L3: TimeHorizonMeter.bucketOf(samples.filter((s) => s.spec.tier === 'L3')),
    };
    return { overall, byTier };
  }

  /** 单桶统计。 */
  private static bucketOf(samples: readonly TimeHorizonSample[]): TimeHorizonBucket {
    const labeled = samples
      .filter((s) => typeof s.spec.humanMinutes === 'number' && s.spec.humanMinutes > 0)
      .map((s) => ({ minutes: s.spec.humanMinutes as number, success: s.success }))
      .sort((a, b) => a.minutes - b.minutes);
    if (labeled.length === 0) {
      return { samples: 0, p50: undefined, p80: undefined };
    }
    return {
      samples: labeled.length,
      p50: TimeHorizonMeter.threshold(labeled, 0.5),
      p80: TimeHorizonMeter.threshold(labeled, 0.8),
    };
  }

  /**
   * 同时长样本合并后累计成功率，返回首次跌破前的最后达标时长。
   *
   * **从未达标返回 `undefined`**（不是 0）：0 分钟是合法的「瞬时任务」读数，把它与
   * 「没有任何时长达到该成功率」混同，会让报告把 L3 这类整体低成功率的档位读成
   * 「时间窗 = 0 分钟」，与真实含义（该档位不存在可用时间窗）相反。
   */
  private static threshold(
    labeled: readonly { minutes: number; success: boolean }[],
    ratio: number,
  ): number | undefined {
    const buckets = new Map<number, { count: number; successes: number }>();
    for (const entry of labeled) {
      const bucket = buckets.get(entry.minutes) ?? { count: 0, successes: 0 };
      bucket.count += 1;
      bucket.successes += Number(entry.success);
      buckets.set(entry.minutes, bucket);
    }
    let successes = 0; let count = 0; let boundary: number | undefined;
    for (const [minutes, bucket] of buckets) {
      successes += bucket.successes;
      count += bucket.count;
      if (successes / count < ratio) return boundary;
      boundary = minutes;
    }
    return boundary;
  }
}
