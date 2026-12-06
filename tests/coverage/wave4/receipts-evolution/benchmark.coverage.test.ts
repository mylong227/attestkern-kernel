/**
 * 覆盖补测：`src/kernel/evolution/benchmark.ts`（能力覆盖基准）。
 *
 * 该文件的 6 个静态方法此前只有 `moireEnergy` 被 `skillSchema` 判据间接走到，
 * 其余（flatten / center / fieldMatch / jointProfile / capabilityCoverage）零覆盖。
 * 这里按「纯函数逐条边界」补齐：
 *  - 空场 / 常量场 / 正交场 / 反相关场（余弦为负必须裁到 0）；
 *  - 显式 `capabilityField` 与按文本派生两条输入路径；
 *  - `moireEnergy` 的零能量与正常能量两种结果。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Benchmark } from '../../../../src/kernel/evolution/benchmark.ts';
import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';

/** 造技能（可选显式能力场）。 */
const skillOf = (name: string, capabilityField?: readonly number[]): Skill => ({
  name,
  description: `${name} 描述`,
  instructions: `${name} 步骤`,
  ...(capabilityField === undefined ? {} : { capabilityField }),
});

/** 逐元素近似相等（浮点用例）。 */
const assertClose = (actual: readonly number[], expected: readonly number[], message: string): void => {
  assert.equal(actual.length, expected.length, `${message}（长度）`);
  for (let index = 0; index < expected.length; index += 1) {
    assert.ok(
      Math.abs(actual[index]! - expected[index]!) < 1e-9,
      `${message}：第 ${String(index)} 项 ${String(actual[index])} != ${String(expected[index])}`,
    );
  }
};

test('Benchmark.flatten：二维场按行优先摊平', () => {
  assert.deepEqual(Benchmark.flatten([]), []);
  assert.deepEqual(
    Benchmark.flatten([
      [1, 2],
      [3, 4],
    ]),
    [1, 2, 3, 4],
  );
});

test('Benchmark.center：逐元素减均值（空场保持空）', () => {
  assert.deepEqual(Benchmark.center([]), []);
  assert.deepEqual(Benchmark.center([5]), [0]);
  assertClose(Benchmark.center([1, 2, 3]), [-1, 0, 1], 'center([1,2,3])');
});

test('Benchmark.fieldMatch：同场=1、空场=0、常量场=0、反相关场裁到 0', () => {
  assert.equal(Benchmark.fieldMatch([1, -1, 1, -1], [1, -1, 1, -1]), 1);
  assert.equal(Benchmark.fieldMatch([], [1, 2]), 0, '空场没有可比较维度');
  assert.equal(Benchmark.fieldMatch([2, 2, 2], [3, 3, 3]), 0, '两常量场去均值后为零向量');
  assert.equal(
    Benchmark.fieldMatch([1, -1, 1, -1], [-1, 1, -1, 1]),
    0,
    '完全反相关 ⇒ 余弦 -1，必须裁剪到 0',
  );
  // 长度不等时按较短者截断比较。
  assert.equal(Benchmark.fieldMatch([1, -1], [1, -1, 7, 7]), 1);
});

test('Benchmark.jointProfile：参考场 = 两场逐点乘积再去均值', () => {
  const a = skillOf('a', [1, 2, 3, 4]);
  const b = skillOf('b', [1, 2, 3, 4]);
  // 乘积 [1,4,9,16]，均值 7.5 ⇒ 中心化 [-6.5,-3.5,1.5,8.5]。
  assertClose(Benchmark.jointProfile(a, b, 2), [-6.5, -3.5, 1.5, 8.5], 'jointProfile 乘积场');
});

test('Benchmark.capabilityCoverage：显式场按重叠度、缺场/长度不符走派生场', () => {
  const field = [1, 2, 3, 4];
  const centered = Benchmark.center(field);
  const explicit = skillOf('explicit', field);
  assert.equal(
    Benchmark.capabilityCoverage(explicit, centered, 2),
    1,
    '候选场与参考场一致 ⇒ 覆盖度 1',
  );

  const derived = skillOf('derived');
  const coverage = Benchmark.capabilityCoverage(derived, centered, 2);
  assert.ok(coverage >= 0 && coverage <= 1, `派生场覆盖度必须在 [0,1]：${String(coverage)}`);

  const wrongLength = skillOf('wrong-length', [1, 2, 3]);
  const fallback = Benchmark.capabilityCoverage(wrongLength, centered, 2);
  assert.ok(fallback >= 0 && fallback <= 1, '长度不符必须回退派生场而不是读越界');
});

test('Benchmark.moireEnergy：零能量场=0，正常场落在 [0,1]，自定义模糊半径可用', () => {
  assert.equal(Benchmark.moireEnergy(skillOf('empty', []), 0), 0, 'n=0 且场为空 ⇒ 0');
  assert.equal(
    Benchmark.moireEnergy(skillOf('constant', new Array<number>(16).fill(0)), 4),
    0,
    '常量场中心化总能量为 0 ⇒ 能量比 0',
  );
  const ramp = skillOf('ramp', Array.from({ length: 16 }, (_unused, index) => index / 15));
  const energy = Benchmark.moireEnergy(ramp, 4);
  assert.ok(energy >= 0 && energy <= 1, `能量比必须在 [0,1]：${String(energy)}`);
  const wideBlur = Benchmark.moireEnergy(ramp, 4, 3);
  assert.ok(wideBlur >= 0 && wideBlur <= 1, `自定义模糊半径仍须落在 [0,1]：${String(wideBlur)}`);

  // 缺显式场时按文本派生（与显式场是两条输入路径，都要走到）。
  const derived = Benchmark.moireEnergy(skillOf('derived-energy'), 4);
  assert.ok(derived >= 0 && derived <= 1, `派生场能量比必须在 [0,1]：${String(derived)}`);
});
