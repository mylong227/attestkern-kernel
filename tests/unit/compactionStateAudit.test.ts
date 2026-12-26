/**
 * 压缩后结构审计复用**当前**摘要重建器的分段标记（2026-11-11 审计 P2 闭环）。
 *
 * 缺陷形态：`CompactionStateAudit` 仍在核对已退役的 8 段 LLM 模板（任务目标/关键决策/
 * 涉及文件/…），而现摘要由 `CompactionReconstructor` 确定性重建（至多 【前期摘要】/
 * 【任务目标（用户原始请求）】/【历史经过】）。只有「任务目标」可能命中 ⇒ 每次压缩都报
 * 「缺 7 段」、`stateAudit.ok` 恒 false，真丢状态与模板不匹配**无法区分**（影子信号失效）。
 *
 * 现口径：按 head 里实际存在的角色要求对应分段标记在场（用户消息 ⇒ 目标段；助手消息 ⇒
 * 历史段），标记取自 `HarnessTexts.compaction` 的同一真源。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CompactionStateAudit } from '../../src/kernel/context/compaction/compactionStateAudit.ts';
import { CompactionStateCodec } from '../../src/kernel/context/compaction/compactionStateCodec.ts';
import { CompactionTriggerSignals } from '../../src/kernel/context/compaction/compactionTriggerSignals.ts';
import { CompactionReconstructor } from '../../src/kernel/context/compaction/compactionReconstructor.ts';
import { HarnessTexts } from '../../src/kernel/core/harnessTexts/harnessTexts.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/model.ts';

/** 目标段标记（与重建器同一文案源；占位符留空即可取出标签行）。 */
const goalLabel = (): string =>
  HarnessTexts.compaction('goalSection', { goal: '' }).split('\n')[0] ?? '';

/** 历史段标记。 */
const historyLabel = (): string =>
  HarnessTexts.compaction('historySection', { history: '' }).split('\n')[0] ?? '';

test('压缩结构审计：确定性重建的摘要必须被判 ok（不得再用已退役的 8 段模板）', () => {
  const head: ModelMessage[] = [
    { role: 'user', content: '把 src/a.ts 的导出改成默认导出' },
    { role: 'assistant', content: '已修改 src/a.ts 并跑了一遍测试' },
  ];
  const summary = CompactionReconstructor.rebuild(head, undefined);
  assert.ok(summary.includes(goalLabel()), '前置：重建摘要含目标段');
  assert.ok(summary.includes(historyLabel()), '前置：重建摘要含历史段');
  const audit = CompactionStateAudit.audit(summary, head);
  assert.equal(audit.ok, true, `重建摘要不得被判缺段：${JSON.stringify(audit.missing)}`);
});

test('零预算不会产生无穷比率，重复的长目标仍能识别', () => {
  const messages: ModelMessage[] = [{ role: 'assistant', content: '', toolCalls: ['a', 'b'].map((id) => ({
    id, name: 'read_file', arguments: { path: 'x'.repeat(100) },
  })) }];
  const signals = CompactionTriggerSignals.measure(messages, 10, 0);
  assert.equal(signals.budgetRatio, 0);
  assert.equal(signals.repetitionRate, 1);
});

test('压缩游标可分别保存审计或触发信号，往返不生成另一项证据', () => {
  const head = [{ role: 'user' as const, content: '记录任务目标' }];
  const summary = CompactionReconstructor.rebuild(head, undefined);
  const audit = CompactionStateAudit.audit(summary, head);
  const signals = { budgetRatio: 0.9, turns: 4, toolResultShare: 0.8, repetitionRate: 0.1, combinedWouldTrigger: true };
  for (const evidence of [{ audit }, { signals }]) {
    const state = { summary, compactedUpTo: 1, headHash: new CompactionStateCodec().headFingerprint(head), ...evidence };
    assert.deepEqual(CompactionStateCodec.decode(CompactionStateCodec.encode(state)), state);
  }
});

test('压缩结构审计：真的丢掉目标段时必须如实报缺（影子信号仍有效）', () => {
  const head: ModelMessage[] = [
    { role: 'user', content: '把 src/a.ts 的导出改成默认导出' },
    { role: 'assistant', content: '已修改 src/a.ts' },
  ];
  const summary = `只有一句话的摘要：改了 src/a.ts\n${historyLabel()}\n- 已修改 src/a.ts`;
  const audit = CompactionStateAudit.audit(summary, head);
  assert.equal(audit.ok, false, '缺目标段必须判不通过（否则影子信号又变成盲的）');
  assert.ok(
    audit.missing.some((entry) => entry.includes(goalLabel())),
    JSON.stringify(audit.missing),
  );
});
