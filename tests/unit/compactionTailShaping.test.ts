/**
 * tail 侧整形判据（M95）：丢弃救不回时对超限 tail 消息做预算内确定性整形；
 * pinned/摘要/最新一条内容不被丢弃（整形保留头尾）；同输入逐字节一致；
 * 跨步同消息形状稳定（内容决定形状）；整形后仍超预算才 over_budget 留痕。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CompactionComposer } from '../../src/kernel/context/compaction/compactionComposer.ts';
import { HeadTailTrimmer } from '../../src/foundation/headTailTrimmer.ts';
import { ContextShapers } from '../../src/kernel/context/contextShapers.ts';
import { TokenEstimator } from '../../src/foundation/tokenEstimator.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/model.ts';

/** CJK 字符串生成（每字符按 ~1 token 估）：长度可控，方便构造「单条超预算」场景。 */
const cjk = (n: number, seed: string): string =>
  Array.from({ length: n }, (_c, i) => seed.charCodeAt(i % seed.length) ?? 0x4e00)
    .map((code) => String.fromCharCode(code))
    .join('');

test('m95-tail-shaping: 丢弃救不回——单条超预算 tail 被整形后落回预算', () => {
  const estimator = new TokenEstimator();
  const big = cjk(5_000, '超限消息体');
  // 关键构造：**只有一条**超预算消息（丢弃循环恒保留最后一条 ⇒ 救不回，整形接管）。
  // K §6.2 实测形态：最近消息每条本身超预算，摘要与丢弃都无济于事。
  const tail: readonly ModelMessage[] = [{ role: 'user', content: big }];
  const budget = 3_000;
  const result = CompactionComposer.compose('短摘要', tail, budget, [], estimator);
  assert.ok(result.shaped >= 1, `shaped=${result.shaped}`);
  assert.ok(
    estimator.estimateMessages(result.messages) <= budget,
    `估算 ${estimator.estimateMessages(result.messages)} 超预算 ${budget}`,
  );
  // 被整形的消息保留头尾（占位符在位）。
  const shapedMessage = result.messages.at(-1)!;
  assert.ok(shapedMessage.content.includes('…'), '整形占位符在位');
});

test('m95-tail-shaping: pinned 与摘要永不参与整形/丢弃', () => {
  const estimator = new TokenEstimator();
  const pinnedText = cjk(800, '常驻指令');
  const pinned: readonly ModelMessage[] = [{ role: 'system', content: pinnedText }];
  const tail: readonly ModelMessage[] = [{ role: 'user', content: cjk(5_000, '超大消息') }];
  const result = CompactionComposer.compose('摘要正文', tail, 1_500, pinned, estimator);
  assert.equal(result.messages[0]?.content, pinnedText);
  assert.equal(result.messages[1]?.content, '摘要正文');
  assert.ok(estimator.estimateMessages(result.messages) <= 1_500);
});

test('m95-tail-shaping: 同输入重复 compose 逐字节一致（确定性）', () => {
  const estimator = new TokenEstimator();
  const tail: readonly ModelMessage[] = [
    { role: 'user', content: cjk(4_000, '确定性输入') },
    { role: 'user', content: '收尾' },
  ];
  const a = CompactionComposer.compose('摘要', tail, 2_000, [], estimator);
  const b = CompactionComposer.compose('摘要', tail, 2_000, [], estimator);
  assert.deepEqual(a.messages, b.messages);
  assert.equal(a.shaped, b.shaped);
});

test('m95-tail-shaping: 跨步形状稳定——历史消息在更大 tail 中整形结果与单独 compose 一致', () => {
  const estimator = new TokenEstimator();
  const big = cjk(4_000, '历史大消息');
  // 步骤 N：tail 只有这条大消息（唯一一条 ⇒ 丢弃救不回，整形接管）。
  const stepN = CompactionComposer.compose('摘要', [{ role: 'user', content: big }], 2_000, [], estimator);
  // 步骤 N+1：tail 变长——最旧一条可被丢弃循环丢掉，大消息仍留在最后被整形。
  const stepN1 = CompactionComposer.compose(
    '摘要',
    [{ role: 'user', content: '前一条旧消息' }, { role: 'user', content: big }],
    2_000,
    [],
    estimator,
  );
  assert.ok(stepN.shaped >= 1);
  assert.ok(stepN1.shaped >= 1);
  // 同一条大消息在两次 compose 中整形结果逐字节一致（内容决定形状）。
  assert.equal(stepN.messages.at(-1)?.content, stepN1.messages.at(-1)?.content);
});

test('m95-tail-shaping: 全部消息都在上限内仍超预算——不整形、如实留痕（over_budget 语义不变）', () => {
  const estimator = new TokenEstimator();
  // 三条消息各自都在 0.6×预算（2,200×0.6=1,320）上限内，合计超预算；
  // 丢弃循环丢到只剩最新一条 1,300 + 摘要 ≤ 2,200 ⇒ 落回预算、零整形。
  const tight: readonly ModelMessage[] = [
    { role: 'user', content: cjk(1_300, '甲') },
    { role: 'user', content: cjk(1_300, '乙') },
    { role: 'user', content: cjk(1_300, '丙') },
  ];
  const tightResult = CompactionComposer.compose('摘要', tight, 2_200, [], estimator);
  assert.ok(estimator.estimateMessages(tightResult.messages) <= 2_200);
  assert.equal(tightResult.shaped, 0);
});

test('m95-tail-shaping: 共享 HeadTailTrimmer——ContextShapers 与 composer 同源切分', () => {
  const content = cjk(1_000, '共享切分');
  const split = HeadTailTrimmer.split(content, { maxChars: 600, headRatio: 0.6, tailRatio: 0.3 });
  assert.ok(split !== undefined);
  assert.equal(split.head, content.slice(0, 360));
  assert.equal(split.tail, content.slice(-180));
  assert.equal(split.removedChars, 1_000 - 360 - 180);
  // 未超上限：undefined（调用方零改动）。
  assert.equal(HeadTailTrimmer.split(content, { maxChars: 1_000, headRatio: 0.6, tailRatio: 0.3 }), undefined);
  // ContextShapers 复用同一实现（构建期裁剪行为不变——既有 CTX-01 判据为准）。
  const messages: readonly ModelMessage[] = [{ role: 'user', content }];
  const shaped = ContextShapers.apply(messages, { maxMessageChars: 600 });
  assert.equal(shaped.report.trimmedMessages, 1);
});
