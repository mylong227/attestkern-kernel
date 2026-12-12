/**
 * CTA 数据面承诺（R4/p06-5）。
 *
 * 缺陷形态：`dataPlaneMerkleRoot` 只覆盖「最后 256 段 × 每段 4096 字符」，且信封里没有任何
 * 截断/段数指示位——两个完全不同的上下文只要尾部窗口相同就产出同一个根（不需要哈希碰撞），
 * 「同一根 ⇒ 同一数据面」的离线复核结论因此不成立。
 *
 * 修复：窗口叶子之外再加一枚承诺叶子（累计段数 + 截断标志 + 逐段累计链摘要），段数/截断
 * 标志同时进信封与审计记录。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ContextTaint } from '../../src/kernel/security/contextTaint/contextTaint.ts';
import { TaintAttestationBuilder } from '../../src/kernel/security/taintAttestationBuilder.ts';

const tail = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${prefix}-tail-${String(index)}`);

test('R4/p06-5：尾部窗口相同、前缀不同 ⇒ 根必须不同（窗口滑动不再是碰撞）', () => {
  const common = tail('same', 256);
  // 窗口上限 256 ⇒ 8 段前缀会被淘汰；旧实现只对存活窗口求根，两者根相同。
  const left = ContextTaint.fromEvents([]);
  const right = ContextTaint.fromEvents([]);
  for (const text of [...tail('left-only', 8), ...common]) left.observe(text, 'external');
  for (const text of [...tail('right-only', 8), ...common]) right.observe(text, 'external');
  assert.notEqual(
    left.merkleRoot(),
    right.merkleRoot(),
    '被窗口淘汰的前缀必须仍改变承诺根（累计链摘要）',
  );
  assert.equal(left.dataPlaneTruncated, true, '发生过窗口淘汰 ⇒ truncated 必须为 true');
  assert.equal(left.dataPlaneChunkCount, 264, '段数含已淘汰段');
});

test('R4/p06-5：相同数据面 ⇒ 同一个根（确定性不受承诺影响）', () => {
  const texts = [...tail('a', 3), ...tail('b', 5)];
  const first = ContextTaint.fromEvents([]);
  const second = ContextTaint.fromEvents([]);
  for (const text of texts) first.observe(text, 'external');
  for (const text of texts) second.observe(text, 'external');
  assert.equal(first.merkleRoot(), second.merkleRoot());
  assert.equal(first.dataPlaneTruncated, false, '未超限/未淘汰时不标记截断');
  assert.equal(first.dataPlaneChunkCount, texts.length);
});

test('R4/p06-5：单段超过 4096 字符 ⇒ truncated 标记为 true（且根覆盖累计摘要）', () => {
  const taint = ContextTaint.fromEvents([]);
  const long = 'x'.repeat(5_000);
  taint.observe(long, 'external');
  taint.observe(`${long}y`, 'external');
  assert.equal(taint.dataPlaneTruncated, true);
  assert.equal(taint.dataPlaneChunkCount, 2);
  const shorter = ContextTaint.fromEvents([]);
  shorter.observe(long, 'external');
  assert.notEqual(taint.merkleRoot(), shorter.merkleRoot(), '第二段的差异必须改变根');
});

test('R4/p06-5：空数据面的根不等于空流根，且仍确定性', () => {
  const empty = ContextTaint.fromEvents([]);
  assert.match(empty.merkleRoot(), /^[0-9a-f]{64}$/u);
  assert.equal(empty.merkleRoot(), ContextTaint.fromEvents([]).merkleRoot());
  assert.equal(empty.dataPlaneChunkCount, 0);
  assert.equal(empty.dataPlaneTruncated, false);
});

test('R4/p06-5：CTA 信封带段数/截断标志，且形状错误给机读码', () => {
  const taint = ContextTaint.fromEvents([]);
  for (const text of tail('env', 3)) taint.observe(text, 'external');
  const attestation = TaintAttestationBuilder.build({
    taint,
    invocationId: 'inv-1',
    parentTraceRef: 'trace-1',
    toolEffectClass: 'STATE_MUTATING',
  });
  assert.equal(attestation.dataPlaneChunkCount, 3);
  assert.equal(attestation.dataPlaneTruncated, false);
  assert.equal(TaintAttestationBuilder.verify(attestation).ok, true);

  const badCount = TaintAttestationBuilder.verify({
    ...attestation,
    dataPlaneChunkCount: 1.5,
  });
  assert.equal(badCount.ok, false);
  assert.ok(badCount.problems.some((problem) => problem.detail.includes('dataPlaneChunkCount')));

  const badFlag = TaintAttestationBuilder.verify({
    ...attestation,
    dataPlaneTruncated: 'true' as unknown as boolean,
  });
  assert.equal(badFlag.ok, false);
  assert.ok(badFlag.problems.some((problem) => problem.detail.includes('dataPlaneTruncated')));
});
