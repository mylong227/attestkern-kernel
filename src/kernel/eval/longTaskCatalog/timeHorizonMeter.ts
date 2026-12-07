import type { LongTaskSpec } from './longTaskSpec.ts';

/** 单档时间窗读数（METR 口径：50%/80% 成功率对应的任务时长分界）。 */
export interface TimeHorizonBucket {
  /** 参与统计的样本数（带 humanMinutes 标注且已判定的任务）。 */
  readonly samples: number;
  /** ≥50% 任务成功的时长分界（分钟）；样本不足时 undefined。 */
  readonly p50?: number | undefined;
  /** ≥80% 任务成功的时长分界（分钟）；样本不足时 undefined。 */
  readonly p80?: number | undefined;
}

/** 全量时间窗报告（按难度分档 + 全量）。 */
export interface TimeHorizonReport {
  readonly overall: TimeHorizonBucket;
  readonly byTier: Readonly<Record<'L1' | 'L2' | 'L3', TimeHorizonBucket>>;
}

/** 单个样本：任务与是否成功。 */
export interface TimeHorizonSample {
  readonly spec: LongTaskSpec;
  readonly success: boolean;
}

/**
 * 时间窗计量（R5，METR 口径移植）。
 *
 * 纯函数：输入「任务 × 成败」样本，输出 50%/80% 双阈值（分钟）。横轴是
 * `spec.humanMinutes`（人类预估时长），未标注的样本不参与统计（不臆造）。
 * 判定规则（确定性）：把样本按时长升序排列后，从短到长累计，找到**累计成功率
 * 首次跌破阈值**的前一个时长作为分界——即「短于该时长的任务有 ≥阈值 概率被解出」。
 */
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
   * 阈值插值：按时长升序累计成功率，取**首次跌破阈值前一个时长**；全部样本都 ≥阈值
   * 时返回最长时长（上界即观测上限）。
   */
  private static threshold(
    labeled: readonly { minutes: number; success: boolean }[],
    ratio: number,
  ): number {
    let successes = 0;
    let boundary = labeled[0]!.minutes;
    for (let index = 0; index < labeled.length; index += 1) {
      const entry = labeled[index]!;
      if (entry.success) successes += 1;
      boundary = entry.minutes;
      if (successes / (index + 1) < ratio) {
        // 跌破：分界取前一个不同时长（首个更长样本即失败带起点）。
        return entry.minutes;
      }
    }
    return boundary;
  }
}
