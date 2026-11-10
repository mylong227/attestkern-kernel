/**
 * 属性判据：GK 分位数草图（M46）。
 *
 * 裁判 = 全量排序数组。核心性质：**严格 ε·n 秩误差界**——对任意查询秩 r，
 * `quantile(⌈r/n⌉/n)` 返回的值在排序数组的 `[r−⌊εn⌋, r+⌊εn⌋]` 带内必有同值出现
 * （GK01 Proposition 1 + Corollary 1 的操作化）。三族流（单调 / 随机 / 对抗）+
 * 重复值域全覆盖；同序列确定性；空间量级护栏。merge 不在本草图能力面（实现头注
 * 「合并」节记录了两种直觉做法被本套判据证伪的过程）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { QuantileSketch } from '../../src/kernel/util/quantileSketch.ts';
import { property, type Random } from './harness.ts';

/** 生成一族流（family 决定形状；对抗族专打压缩/查询的边界假设）。 */
const nextStream = (random: Random, family: string): number[] => {
  const size = random.int(64, 512);
  const stream: number[] = [];
  if (family === 'ascending') {
    for (let index = 0; index < size; index += 1) stream.push(index * 3 + random.int(0, 2));
  } else if (family === 'descending') {
    for (let index = 0; index < size; index += 1) stream.push(size * 3 - index * 3 - random.int(0, 2));
  } else if (family === 'duplicates') {
    for (let index = 0; index < size; index += 1) stream.push(random.int(1, 8));
  } else if (family === 'sawtooth') {
    for (let index = 0; index < size; index += 1) stream.push((index % 17) * 100 + random.int(0, 99));
  } else if (family === 'outlier') {
    // 前半大离群、后半密集小值——专打「新最小/最大」边界与 band 吸收。
    for (let index = 0; index < size; index += 1) {
      stream.push(index < size / 2 ? random.int(1_000_000, 2_000_000) : random.int(1, 50));
    }
  } else {
    for (let index = 0; index < size; index += 1) stream.push(random.int(-1000, 1000));
  }
  return stream;
};

/** 核心校验：逐秩带内命中（裁判 = 排序数组）。 */
const assertEpsilonBound = (sketch: QuantileSketch, sorted: readonly number[], epsilon: number): void => {
  const total = sorted.length;
  const budget = Math.floor(epsilon * total);
  for (let rank = 1; rank <= total; rank += 1) {
    const got = sketch.quantile(rank / total);
    assert.ok(
      Number.isFinite(got),
      `q=${String(rank / total)} 返回非有限值（n=${String(total)}）`,
    );
    // 实现契约的秩口径是 ⌈q·n⌉——浮点边界（如 103/369×369→104.000…001）按实现口径
    // 对齐后再校验带（保证是「对请求秩 ⌈q·n⌉ 的 εn 界」，不是对浮点扰动 ±1）。
    const effectiveRank = Math.min(total, Math.max(1, Math.ceil((rank / total) * total)));
    const low = Math.max(0, effectiveRank - 1 - budget);
    const high = Math.min(total - 1, effectiveRank - 1 + budget);
    let hit = false;
    for (let index = low; index <= high; index += 1) {
      if (sorted[index] === got) {
        hit = true;
        break;
      }
    }
    assert.ok(hit, `秩 ${String(effectiveRank)}/${String(total)}（ε=${String(epsilon)}）返回 ${String(got)}，带 [${String(low)},${String(high)}] 内无同值`);
  }
};

test('math.gkQuantile.bound：任意流任意秩误差 ≤ ε·n（对拍全量排序）', () => {
  property('GK 严格界', 0x67c1, 40, (random) => {
    const family = random.pick(['ascending', 'descending', 'random', 'duplicates', 'sawtooth', 'outlier']);
    const epsilon = random.pick([0.05, 0.1]);
    const stream = nextStream(random, family);
    const sketch = new QuantileSketch(epsilon);
    for (const value of stream) sketch.insert(value);
    assert.equal(sketch.size(), stream.length);
    const sorted = [...stream].sort((a, b) => a - b);
    assertEpsilonBound(sketch, sorted, epsilon);
  });
});

test('math.gkQuantile.deterministic：同序列同输出；空集 NaN；压缩真实生效', () => {
  property('GK 确定性', 0x2ea7, 40, (random) => {
    const epsilon = 0.01;
    const stream = nextStream(random, 'sawtooth');
    const run = (): number[] => {
      const sketch = new QuantileSketch(epsilon);
      for (const value of stream) sketch.insert(value);
      const ranks = [1, Math.floor(stream.length / 4), Math.floor(stream.length / 2), stream.length];
      return ranks.map((rank) => sketch.quantile(rank / stream.length));
    };
    assert.deepEqual(run(), run());
    const sketch = new QuantileSketch(epsilon);
    assert.ok(Number.isNaN(sketch.quantile(0.5)));
    for (const value of stream) sketch.insert(value);
    // 压缩真实生效（数量级护栏）：ε=0.01 时摊销压缩节奏较疏，按 GK01 空间口径
    // O(ε⁻¹·log(εn)) 取宽裕上限，只防「完全不压缩」退化。
    const spaceGuard = Math.ceil(1 / epsilon) * Math.ceil(Math.log2(epsilon * stream.length + 2)) + Math.ceil(1 / (2 * epsilon)) + 64;
    assert.ok(
      sketch.centroidCount() <= spaceGuard,
      `元组数 ${String(sketch.centroidCount())} 超出量级护栏 ${String(spaceGuard)}`,
    );
  });
});

test('math.gkQuantile.large：2 万样本 ε=0.01 逐秩界成立且空间 O(ε⁻¹·log(εn)) 量级', () => {
  const epsilon = 0.01;
  const total = 20_000;
  const sketch = new QuantileSketch(epsilon);
  const stream: number[] = [];
  // 对抗形态：三段（升、重复域、降）+ 两端离群，覆盖全部插入分支。
  for (let index = 0; index < total; index += 1) {
    if (index < 100) stream.push(500_000 + index);
    else if (index < total - 100) stream.push((index * 7919) % 997);
    else stream.push(-500_000 - (total - index));
  }
  for (const value of stream) sketch.insert(value);
  const sorted = [...stream].sort((a, b) => a - b);
  const budget = Math.floor(epsilon * total);
  for (const rank of [1, 2, 100, 5_000, 10_000, 15_000, 19_900, total - 1, total]) {
    const got = sketch.quantile(rank / total);
    const effectiveRank = Math.min(total, Math.max(1, Math.ceil((rank / total) * total)));
    const low = Math.max(0, effectiveRank - 1 - budget);
    const high = Math.min(total - 1, effectiveRank - 1 + budget);
    assert.ok(
      sorted.slice(low, high + 1).includes(got),
      `秩 ${String(effectiveRank)} 返回 ${String(got)} 不在带内`,
    );
  }
  // 空间量级护栏（数量级，不精确断言）：理论 O(ε⁻¹·log(εn)) ≈ 100 × 7.6 ≈ 760。
  assert.ok(sketch.centroidCount() <= 2_000, `元组数 ${String(sketch.centroidCount())} 超出量级护栏`);
});
