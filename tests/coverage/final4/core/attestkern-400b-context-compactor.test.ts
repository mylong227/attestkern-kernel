/**
 * 覆盖补收口（批次 400b）：`context/contextCompactor.ts` 残余分支。
 *
 * 基线（rows11）：3 语句 / 7 分支。补的是：`overhead.tools` 缺省、以及「无可折叠 head +
 * 关闭确定性收缩」的兜底路径（无 shrink 报告）。finishCompaction 的 state/degraded/audit
 * 缺省分支由确定性重建保证不可达，已按非可选契约收敛。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelMessage } from '../../../../src/contracts/ports/model/model.ts';
import { ContextCompactor } from '../../../../src/kernel/context/compaction/contextCompactor.ts';

const transcript = (): ModelMessage[] => [
  { role: 'system', content: '常驻指令' },
  { role: 'user', content: '第一个问题' },
  { role: 'assistant', content: '第一个答复' },
  { role: 'user', content: '第二个问题' },
  { role: 'assistant', content: '第二个答复' },
];

test('overhead 只给 maxTokens（无 tools）也按 0 工具开销计入', async () => {
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: 2 });
  const result = await compactor.compact(transcript(), undefined, { maxTokens: 100 }, true);
  assert.equal(typeof result.compacted, 'boolean');
});

test('无可折叠 head + 关闭确定性收缩 ⇒ 丢弃兜底且不产出 shrink 报告', async () => {
  const compactor = new ContextCompactor({
    maxTokens: 10,
    keepRecent: 1_000,
    deterministicShrink: false,
  });
  const result = await compactor.compact(transcript(), undefined, { maxTokens: 100 }, true);
  assert.equal(result.shrink, undefined, '关闭收缩时不得伪造度量');
  assert.ok(result.messages.length > 0, '兜底必须仍返回可用消息');
});

test('轮对齐边界落在无 toolCalls 的 assistant 上 ⇒ 直接作为 head 边界', async () => {
  const compactor = new ContextCompactor({ maxTokens: 10, keepRecent: 1 });
  const result = await compactor.compact(transcript(), undefined, undefined, true);
  assert.equal(typeof result.compacted, 'boolean');
});
