/**
 * 属性判据：UCB1 多臂老虎机（冷启动 / 夹取 / 确定性 / 记账一致性）。
 *
 * UCB1 的数学承诺是「有界 regret」；完整 regret 界需要分布假设，这里钉的是它的
 * **可机检骨架**：每个臂先各试一次、奖励被夹取到 [0,1]、同序列同选择、统计自洽。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Ucb1Bandit } from '../../src/kernel/util/concurrency/ucb1Bandit.ts';
import { property } from './harness.ts';

test('math.ucb1.cold-start：每个臂先各试一次（按下标顺序）', () => {
  property('UCB1 冷启动', 0xa11, 100, (random) => {
    const armCount = random.int(1, 8);
    const bandit = new Ucb1Bandit(armCount);
    for (let arm = 0; arm < armCount; arm += 1) {
      assert.equal(bandit.select(), arm);
      bandit.record(arm, random.next());
    }
  });
});

test('math.ucb1.reward-clamp：任意奖励输入下均值恒在 [0,1]', () => {
  property('UCB1 奖励夹取', 0xb22, 200, (random) => {
    const armCount = random.int(1, 6);
    const bandit = new Ucb1Bandit(armCount);
    const raw = random.pick([-10, -0.5, 0, 0.5, 1, 2, 1e9, Number.NaN, Infinity]);
    const arm = random.int(0, armCount - 1);
    bandit.record(arm, raw);
    const stats = bandit.statsOf(arm);
    assert.ok(stats.mean >= 0 && stats.mean <= 1);
    assert.equal(stats.pulls, 1);
    assert.equal(bandit.totalPulls(), 1);
  });
});

test('math.ucb1.deterministic：同一奖励序列产生同一选择序列', () => {
  property('UCB1 确定性', 0xc33, 150, (random) => {
    const armCount = random.int(1, 6);
    const rewards = Array.from({ length: 40 }, () => random.next());
    const play = (): number[] => {
      const bandit = new Ucb1Bandit(armCount);
      const choices: number[] = [];
      for (const reward of rewards) {
        const arm = bandit.select();
        choices.push(arm);
        bandit.record(arm, reward);
      }
      return choices;
    };
    assert.deepEqual(play(), play());
  });
});

test('math.ucb1.accounting：统计与总 pull 数自洽', () => {
  property('UCB1 记账', 0xd44, 150, (random) => {
    const armCount = random.int(1, 6);
    const bandit = new Ucb1Bandit(armCount);
    for (let step = 0; step < 30; step += 1) {
      bandit.record(random.int(0, armCount - 1), random.next());
    }
    let pulls = 0;
    for (let arm = 0; arm < armCount; arm += 1) {
      pulls += bandit.statsOf(arm).pulls;
      assert.ok(bandit.statsOf(arm).mean >= 0 && bandit.statsOf(arm).mean <= 1);
    }
    assert.equal(pulls, 30);
    assert.equal(bandit.totalPulls(), 30);
  });
});
