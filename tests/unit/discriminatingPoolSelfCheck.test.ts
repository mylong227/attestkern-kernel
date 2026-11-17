/**
 * 区分性检索池纯度自检判据（M97 review-r13 收口）：池生成器的机制声明必须由
 * 机检背书——邻居/混淆事实不复制答案文本、非档案事实不提目标实体 id、邻居事实
 * 不泄漏目标别名（review P1-2 / P2-1 / P2-2 的行为断言，字符串 gate 检不出这类脱节）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

// scripts 下的 .mjs fixture 经 vitest 直接 import（TS 测试消费 JS 模块）。
import { DiscriminatingPool } from '../../scripts/eval/fixtures/discriminatingPool.mjs';

test('m97-pool-self-check: 池纯度——答案不重复 / 非档案不提目标 id / 邻居不泄漏目标别名', () => {
  const violations = DiscriminatingPool.selfCheck(10);
  assert.deepEqual(violations, [], `池纯度违规：${violations.join('；')}`);
});

test('m97-pool-self-check: 标定域上界（count=10，CLI 上限）纯度成立', () => {
  const bundles = DiscriminatingPool.build(10);
  assert.equal(bundles.length, 3);
  assert.deepEqual(bundles.map((bundle: { tier: string }) => bundle.tier), ['easy', 'medium', 'hard']);
  for (const bundle of bundles) {
    assert.equal(bundle.cases.length, 10);
  }
});
