import { describe, expect, it } from 'vitest';
import { TimeHorizonMeter } from '../../src/eval.ts';
import type { LongTaskSpec, TimeHorizonSample } from '../../src/eval.ts';

/** R5：时间窗计量（METR 口径）纯函数契约。 */
describe('TimeHorizonMeter', () => {
  const spec = (id: string, minutes: number | undefined, tier: 'L1' | 'L2' | 'L3' = 'L1'): LongTaskSpec =>
    ({
      id,
      prompt: 'p',
      repo: 'r',
      verifyCommand: 'node verify.mjs',
      expectedFiles: [],
      timeoutMs: 60_000,
      maxTokens: 40_000,
      tier,
      ...(minutes !== undefined ? { humanMinutes: minutes } : {}),
    }) as unknown as LongTaskSpec;

  const sample = (id: string, minutes: number | undefined, success: boolean, tier?: 'L1' | 'L2' | 'L3'): TimeHorizonSample =>
    ({ spec: spec(id, minutes, tier), success });

  it('无标注样本：samples=0、阈值 undefined（不臆造）', () => {
    const report = TimeHorizonMeter.measure([sample('a', undefined, true)]);
    expect(report.overall.samples).toBe(0);
    expect(report.overall.p50).toBeUndefined();
    expect(report.overall.p80).toBeUndefined();
  });

  it('短任务全过：阈值上界即最长观测时长', () => {
    const report = TimeHorizonMeter.measure([
      sample('a', 10, true),
      sample('b', 20, true),
      sample('c', 30, true),
    ]);
    expect(report.overall.samples).toBe(3);
    expect(report.overall.p50).toBe(30);
    expect(report.overall.p80).toBe(30);
  });

  it('成功率跌破时返回最后达标时长', () => {
    // 5/10/20 成、40 失败：40 处累计成功率 0.75，最后满足 0.8 的时长为 20。
    // p50：0.75 仍 ≥0.5，全序列最小 0.75 ≥ 0.5 ⇒ 上界 40。
    const report = TimeHorizonMeter.measure([
      sample('a', 5, true),
      sample('b', 10, true),
      sample('c', 20, true),
      sample('d', 40, false),
    ]);
    expect(report.overall.p80).toBe(20);
    expect(report.overall.p50).toBe(40);
  });

  it('按 tier 分桶独立统计', () => {
    const report = TimeHorizonMeter.measure([
      sample('l1', 10, true, 'L1'),
      sample('l3', 60, false, 'L3'),
    ]);
    expect(report.byTier.L1?.samples).toBe(1);
    expect(report.byTier.L3?.samples).toBe(1);
    expect(report.overall.samples).toBe(2);
  });

  it('首个未达标时长不计入能力窗口；从未达标返回 undefined（0 分钟是合法读数，不冒用）', () => {
    const report = TimeHorizonMeter.measure([sample('a', 10, true), sample('b', 20, false), sample('c', 30, false)]);
    expect(report.overall).toEqual({ samples: 3, p50: 20, p80: 10 });
    // 从未达标：没有可用时间窗 ⇒ undefined，而不是伪造 0 分钟。
    expect(TimeHorizonMeter.measure([sample('none', 10, false)]).overall).toEqual({
      samples: 1,
      p50: undefined,
      p80: undefined,
    });
  });

  it('同一时长先合并，排列不影响结果', () => {
    const entries = [sample('fail', 10, false), sample('pass', 10, true), sample('long', 20, true)];
    expect(TimeHorizonMeter.measure(entries)).toEqual(TimeHorizonMeter.measure([...entries].reverse()));
    // p50：10 分钟处 0.5 ≥ 0.5 达标，20 分钟处 0.667 ≥ 0.5 ⇒ 上界 20。
    // p80：10 分钟处 0.5 < 0.8 即跌破，从未达标 ⇒ undefined。
    expect(TimeHorizonMeter.measure(entries).overall).toEqual({ samples: 3, p50: 20, p80: undefined });
  });

  it('同输入两次统计逐字段一致（确定性）', () => {
    const samples = [
      sample('a', 5, true),
      sample('b', 15, false),
      sample('c', 25, true, 'L2'),
    ];
    const first = TimeHorizonMeter.measure(samples);
    const second = TimeHorizonMeter.measure([...samples].reverse());
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});
