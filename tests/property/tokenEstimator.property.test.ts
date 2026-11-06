/**
 * 属性判据：TokenEstimator（单调 / 可加 / 缓存不改变结果 / 消息开销）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  MESSAGE_OVERHEAD_TOKENS,
  TokenEstimator,
} from '../../src/kernel/context/tokenEstimator.ts';
import { property } from './harness.ts';

test('math.tokens.monotonic：追加字符不会让估算值下降', () => {
  property('Token 单调', 0x70c1, 150, (random) => {
    let text = '';
    let previous = 0;
    for (let step = 0; step < 30; step += 1) {
      text += random.pick(['a', '中', ' ', '\n', '😀', 'Z']);
      const current = new TokenEstimator().estimate(text);
      assert.ok(current >= previous, `estimate 不应下降：${previous} → ${current}`);
      previous = current;
    }
  });
});

test('math.tokens.additive：消息列表估算 = 逐条估算之和（无原生）', () => {
  property('Token 可加', 0x70c2, 120, (random) => {
    const messages = Array.from({ length: random.int(0, 8) }, () => ({
      content: random.string(40),
    }));
    const estimator = new TokenEstimator();
    const sum = messages.reduce((total, message) => total + estimator.estimateMessage(message), 0);
    assert.equal(estimator.estimateMessages(messages), sum);
  });
});

test('math.tokens.overhead：消息估算不低于正文 + 固定开销', () => {
  property('Token 开销', 0x70c3, 120, (random) => {
    const content = random.string(60);
    const estimator = new TokenEstimator();
    assert.equal(
      estimator.estimateMessage({ content }),
      estimator.estimate(content) + MESSAGE_OVERHEAD_TOKENS,
    );
  });
});

test('math.tokens.cache：缓存命中与冷算结果一致（长文本路径）', () => {
  property('Token 缓存不变性', 0x70c4, 40, (random) => {
    const text = random.string(200).repeat(4); // ≥512 触发缓存路径
    const warm = new TokenEstimator();
    const first = warm.estimate(text);
    const second = warm.estimate(text);
    const cold = new TokenEstimator().estimate(text);
    assert.equal(first, second);
    assert.equal(first, cold);
  });
});
