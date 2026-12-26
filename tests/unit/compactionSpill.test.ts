/**
 * 压缩摘要必须「内存有界 + 用户信息不丢」（2026-11-10 信息保全改造）。
 *
 * 旧方案把上一代摘要截成「头 40% + 尾 60%」并标注省略——摘要里的任务目标/约束/结论
 * 就是用户信息，静默裁掉等于让模型永久失忆。现方案：超内联预算时**全文写入 SpillPort**
 * （`spill_read` 可读回），内联只留定位句柄；无外溢通道时原样保留（宁可上下文大，不丢字）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SpillHandle } from '../../src/contracts/ports/memory/spill/spillHandle.ts';
import type { SpillPort } from '../../src/contracts/ports/memory/spill/spillPort.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/model.ts';
import { ContextCompactor } from '../../src/kernel/context/compaction/contextCompactor.ts';

/** 内存外溢桩：完整保存内容，模拟 spill_read 读回。 */
class FakeSpill implements SpillPort {
  public readonly name = 'fake-spill';
  public readonly store = new Map<string, string>();
  private seq = 0;

  public async spill(content: string, _sessionId: string): Promise<SpillHandle> {
    this.seq += 1;
    const id = `spill-${String(this.seq)}`;
    this.store.set(id, content);
    return { id, bytes: Buffer.byteLength(content, 'utf8') };
  }

  public async read(id: string): Promise<string | undefined> {
    return this.store.get(id);
  }
}

/** 构造第 i 轮：user → assistant(tool_call) → tool(result) → assistant(结论)。 */
const round = (i: number): readonly ModelMessage[] => [
  {
    role: 'user',
    content: `任务 ${String(i)}：读取文件并汇总第 ${String(i)} 部分。${'细节约束'.repeat(60)}`,
  },
  {
    role: 'assistant',
    content: `第 ${String(i)} 轮调用工具。`,
    toolCalls: [
      { id: `call_${String(i)}`, name: 'read_file', arguments: { path: `f${String(i)}.ts` } },
    ],
  },
  { role: 'tool', toolCallId: `call_${String(i)}`, content: `line ${String(i)} 的正文内容` },
  {
    role: 'assistant',
    content: `第 ${String(i)} 轮结论：文件 f${String(i)}.ts 已读完。${'结论细节'.repeat(60)}`,
  },
];

/** 首轮就包含一句必须被保住的用户目标。 */
const firstGoal = '用户目标：最终交付必须保留 Windows 路径与构建顺序。';

test('连续 60 轮压缩：内联摘要保持有界，全文可经 spill_read 读回（信息不丢）', async () => {
  const spill = new FakeSpill();
  const compactor = new ContextCompactor({
    maxTokens: 260,
    keepRecent: 2,
    deterministicShrink: false,
    spill,
  });
  let messages: readonly ModelMessage[] = [{ role: 'user', content: firstGoal }, ...round(1)];
  let state: Awaited<ReturnType<ContextCompactor['compact']>>['state'];
  let lastSummary = '';
  for (let i = 2; i <= 60; i += 1) {
    messages = [...messages, ...round(i)];
    const result = await compactor.compact(messages, state, undefined, true, 'sess-info');
    assert.equal(result.compacted, true, `第 ${String(i)} 轮必须发生压缩`);
    state = result.state;
    assert.ok(state !== undefined, `第 ${String(i)} 轮必须写回压缩游标`);
    lastSummary = state.summary;
    assert.ok(
      lastSummary.length <= 30_000,
      `第 ${String(i)} 轮内联摘要必须有界（实际 ${String(lastSummary.length)}）`,
    );
  }
  assert.match(lastSummary, /spill_read/u, '超预算的上一代摘要必须给出可读回句柄');
  assert.ok(spill.store.size > 0, '至少有一次外溢发生');
  const spilledTexts = [...spill.store.values()];
  assert.ok(
    spilledTexts.some((text) => text.includes(firstGoal)),
    '用户最初目标必须能在外溢全文里找到（不得被裁掉）',
  );
});

test('无外溢通道：不截断，上一代摘要原文保留（信息优先于上下文大小）', async () => {
  const compactor = new ContextCompactor({ maxTokens: 200, keepRecent: 2 });
  let messages: readonly ModelMessage[] = [{ role: 'user', content: firstGoal }, ...round(1)];
  let state: Awaited<ReturnType<ContextCompactor['compact']>>['state'];
  for (let i = 2; i <= 20; i += 1) {
    messages = [...messages, ...round(i)];
    const result = await compactor.compact(messages, state, undefined, true, 'sess-no-spill');
    state = result.state;
  }
  assert.ok(state !== undefined);
  assert.ok(state.summary.includes(firstGoal), '无外溢时也必须保留最初的用户目标');
  assert.ok(!state.summary.includes('省略'), '不得出现省略/截断标记');
});
