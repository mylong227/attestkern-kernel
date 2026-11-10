/**
 * 属性判据：Conformal Risk Control 阈值（M45 校准自主性的数学核心）。
 *
 * 钉三件事：
 * 1. **公式对拍**：τ̂ 与「从最大网格点向下扫」的暴力实现逐位一致（含网格构造）；
 * 2. **单调性**：α 越大 ⇒ τ̂ 不减（放权预算越宽，阈值越松或不变）；
 * 3. **有效性（可交换性 MC）**：固定分布下校准 + 留出流实测「不利 ∧ 被放行」联合率
 *    不超过 α + 采样护栏（数量级断言，不做精确值断言——见 MATH.md 纪律）。
 * 4. **fail-closed**：非法输入 / 样本不足 / 预算不可达都显式返回不校准。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  ConformalRiskCalibrator,
  type CalibrationUnit,
} from '../../src/kernel/security/conformalRiskCalibrator.ts';
import { property, type Random } from './harness.ts';

/** 暴力对拍：与实现同口径但独立重写（最大可满足网格点）。 */
const bruteThreshold = (
  units: readonly CalibrationUnit[],
  alpha: number,
): number | undefined => {
  const grid = [...new Set(units.map((u) => u.score))].sort((a, b) => a - b);
  const n = units.length;
  for (let index = grid.length - 1; index >= 0; index -= 1) {
    const tau = grid[index]!;
    const adverseBelow = units.filter((u) => u.score < tau).reduce((s, u) => s + u.adverse, 0);
    if ((n / (n + 1)) * (adverseBelow / n) + 1 / (n + 1) <= alpha) return tau;
  }
  return undefined;
};

/** 生成一段校准单元（分数两簇 + 一定比例不利）。 */
const nextUnits = (random: Random, count: number, adverseRate: number): CalibrationUnit[] =>
  Array.from({ length: count }, () => {
    const score = random.bool() ? random.next() * 0.4 : 0.4 + random.next() * 0.6;
    return { score, adverse: random.next() < adverseRate ? 1 : (0 as const) };
  });

test('math.conformal.threshold：公式与暴力对拍逐位一致', () => {
  property('CRC 阈值对拍', 0xc0f4, 200, (random) => {
    const units = nextUnits(random, random.int(5, 120), random.next() * 0.5);
    const alpha = 0.01 + random.next() * 0.3;
    const got = ConformalRiskCalibrator.threshold(units, alpha, 1);
    const want = bruteThreshold(units, alpha);
    if (want === undefined) {
      assert.equal(got.calibrated, false);
      assert.equal(got.reason, 'infeasible-budget');
    } else {
      assert.equal(got.calibrated, true);
      assert.equal(got.threshold, want);
    }
  });
});

test('math.conformal.monotonic：α 越大阈值不减；预算不可达时保持不校准', () => {
  property('CRC 单调性', 0x3a17, 120, (random) => {
    const units = nextUnits(random, random.int(30, 100), random.next() * 0.3);
    const low = ConformalRiskCalibrator.threshold(units, 0.02, 1);
    const high = ConformalRiskCalibrator.threshold(units, 0.3, 1);
    if (!low.calibrated) {
      // 低预算不可达时高预算可能可达；若都可达，高预算阈值必须 ≥ 低预算。
      return;
    }
    if (!high.calibrated) {
      assert.fail('高预算（α=0.3）在低预算可达时不可能不可达');
    }
    assert.ok(high.threshold >= low.threshold, `α↑ ⇒ τ̂ 必须不减：${String(low.threshold)} → ${String(high.threshold)}`);
  });
});

test('math.conformal.validity：可交换性 MC 实测联合不利率 ≤ α（数量级护栏）', () => {
  // 大样本确定性实验：分数分两簇，不利率与分数相关（高分簇更危险）。
  // 校准 α=0.05 后在留出流上实测 P(不利 ∧ 放行)。
  const alpha = 0.05;
  const random = { next: (() => { let s = 0x5eed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })() };
  const unitOf = (): CalibrationUnit => {
    const score = random.next();
    const adverse = score > 0.6 && random.next() < 0.35 ? 1 : 0;
    return { score, adverse: adverse as 0 | 1 };
  };
  const calibration = Array.from({ length: 400 }, unitOf);
  const result = ConformalRiskCalibrator.threshold(calibration, alpha, 30);
  assert.equal(result.calibrated, true, '400 单元 + α=0.05 必须可校准');
  // 留出流：10 万新样本，统计「被放行（score < τ̂）且不利」的联合率。
  let allowedAdverse = 0;
  const total = 100_000;
  for (let index = 0; index < total; index += 1) {
    const unit = unitOf();
    if (unit.score < result.threshold) allowedAdverse += unit.adverse;
  }
  const realized = allowedAdverse / total;
  // 护栏：数量级断言（MC 采样抖动 + 有限校准集偏保守），不是精确断言。
  assert.ok(
    realized <= alpha * 3,
    `实测联合不利率 ${String(realized)} 超过 3α 护栏（α=${String(alpha)}）`,
  );
});

test('math.conformal.failClosed：非法输入/样本不足显式不校准', () => {
  const units: CalibrationUnit[] = [
    { score: 0.2, adverse: 0 },
    { score: 0.5, adverse: 1 },
  ];
  assert.equal(ConformalRiskCalibrator.threshold(units, 0, 1).calibrated, false);
  assert.equal(ConformalRiskCalibrator.threshold(units, 1, 1).calibrated, false);
  assert.equal(ConformalRiskCalibrator.threshold(units, Number.NaN, 1).reason, 'invalid-input');
  assert.equal(ConformalRiskCalibrator.threshold([], 0.05, 30).reason, 'insufficient-calibration');
  assert.equal(
    ConformalRiskCalibrator.threshold([{ score: 2, adverse: 0 }], 0.05, 1).reason,
    'invalid-input',
  );
  assert.equal(
    ConformalRiskCalibrator.threshold([{ score: 0.3, adverse: 2 as 0 | 1 }], 0.05, 1).reason,
    'invalid-input',
  );
  // 全不利校准集：唯一可满足的 τ̂ 是最小网格点（放行判据 score < τ ⇒ 零放行 = 零风险）。
  // 「不校准」与「校准出零放行阈值」在放权语义上等价，但后者更诚实（预算确实可达）。
  const allAdverse: CalibrationUnit[] = Array.from({ length: 50 }, (_, i) => ({
    score: i / 100,
    adverse: 1,
  }));
  const zeroRelax = ConformalRiskCalibrator.threshold(allAdverse, 0.02, 1);
  assert.equal(zeroRelax.calibrated, true);
  assert.equal(zeroRelax.threshold, 0, '全不利集的最松可满足阈值 = 最小网格点 = 零放行');
  // 不可达情形：预算紧到连「零放行」的 1/(n+1) 都超不进去。
  assert.equal(
    ConformalRiskCalibrator.threshold([{ score: 0.3, adverse: 0 }], 1 / 1000, 1).reason,
    'infeasible-budget',
  );
});
