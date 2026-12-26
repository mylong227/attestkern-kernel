/**
 * 最终收口（context 域）：`CompactionComposer` 的边界收口。
 *
 * 覆盖目标：首层丢弃循环「无可再丢（0 条 / 1 条 tail）」的两个出口、
 * 空 tail + 超预算 prefix 的整形守卫、`dropOldest` 单条 body 的兜底，
 * 以及「content 很短但 toolCalls 参数撑大估算」时 `split === undefined` 的原样保留分支。
 *
 * 已知不可达（结构性死代码，已在实现中删除）：整形后不可能再剩 ≥2 条 tail，
 * 因此原「整形后再丢一轮」循环与「未超单条上限即原样返回」分支均不可达。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CompactionComposer } from '../../../../src/kernel/context/compaction/compactionComposer.ts';
import { TokenEstimator } from '../../../../src/foundation/tokenEstimator.ts';
import type { ModelMessage } from '../../../../src/contracts/ports/model/model.ts';

/** 可控长度的 CJK 文本（CJK ≈ 1 token/字符）。 */
const cjk = (length: number, seed: string): string =>
  Array.from({ length }, (_item, index) => seed.charCodeAt(index % seed.length) ?? 0x4e00)
    .map((code) => String.fromCharCode(code))
    .join('');

test('compose：单条超预算 tail 无可再丢（dropped=0）且预算过小 ⇒ 跳过整形、如实留痕', () => {
  const estimator = new TokenEstimator();
  const tail: readonly ModelMessage[] = [{ role: 'user', content: cjk(400, '小预算') }];
  const result = CompactionComposer.compose('摘要', tail, 100, [], estimator);
  // 预算 100 ⇒ 上限 60 < 整形占位符下限 80：不做「清成占位符」的假整形。
  assert.equal(result.shaped, 0);
  assert.equal(result.dropped, 0);
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages.at(-1)?.content, tail[0]?.content);
});

test('compose：空 tail + 超预算 prefix ⇒ 丢弃循环以 0 条收口，整形器空转', () => {
  const estimator = new TokenEstimator();
  const result = CompactionComposer.compose(cjk(500, '超长摘要'), [], 100, [], estimator);
  assert.equal(result.dropped, 0);
  assert.equal(result.shaped, 0);
  assert.equal(result.messages.length, 1);
});

test('compose：content 很短但 toolCalls 参数撑大估算 ⇒ split 为 undefined，原样保留', () => {
  const estimator = new TokenEstimator();
  const tail: readonly ModelMessage[] = [
    {
      role: 'assistant',
      content: '短',
      toolCalls: [{ id: 'call-final-a', name: 'shell', arguments: { payload: 'x'.repeat(9_000) } }],
    },
  ];
  const result = CompactionComposer.compose('摘要', tail, 2_000, [], estimator);
  assert.equal(result.shaped, 0);
  assert.equal(result.dropped, 0);
  assert.equal(result.messages.at(-1)?.content, '短');
  assert.deepEqual(result.messages.at(-1)?.toolCalls, tail[0]?.toolCalls);
});

test('dropOldest：body 只剩一条时以 dropped=0 收口（不丢最新事实）', () => {
  const estimator = new TokenEstimator();
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: '常驻指令' },
    { role: 'user', content: cjk(200, '最新事实') },
  ];
  const result = CompactionComposer.dropOldest(messages, 10, estimator);
  assert.equal(result.dropped, 0);
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages.at(-1)?.content, messages.at(-1)?.content);
});

test('dropOldest：可丢整轮时先按轮丢弃，再以 dropped=0 收口（历史大消息让位给最新事实）', () => {
  const estimator = new TokenEstimator();
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: '常驻指令' },
    { role: 'user', content: cjk(2_000, '旧轮') },
    { role: 'user', content: cjk(300, '新轮') },
  ];
  const result = CompactionComposer.dropOldest(messages, 400, estimator);
  assert.equal(result.dropped, 1, '旧轮整轮丢弃');
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages.at(-1)?.content, messages.at(-1)?.content);
});

test('leadingSystemMessages：只取前导连续 system 段，遇到非 system 即停', () => {
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: '甲' },
    { role: 'system', content: '乙' },
    { role: 'user', content: '丙' },
    { role: 'system', content: '丁' },
  ];
  const leading = CompactionComposer.leadingSystemMessages(messages);
  assert.deepEqual(
    leading.map((message) => message.content),
    ['甲', '乙'],
  );
});

test('dropOldest：全部是前导 system（body 为空）⇒ 同样以 dropped=0 收口', () => {
  const estimator = new TokenEstimator();
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: cjk(300, '甲') },
    { role: 'system', content: cjk(300, '乙') },
  ];
  const result = CompactionComposer.dropOldest(messages, 10, estimator);
  assert.equal(result.dropped, 0);
  assert.equal(result.messages.length, 2);
});
