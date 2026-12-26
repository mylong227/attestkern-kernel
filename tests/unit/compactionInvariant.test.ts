/**
 * 单元测试：压缩不变量（原 tests/contract，2026-11-03 移位）。
 *
 * 移位原因：本文件直接 import 非公开符号 `ContextCompactor`（盘点 A3 指出
 * 「契约 32 例只经公开入口」对它不成立）。压缩的**端到端**契约（确定性、user 保真）
 * 由 tests/contract/compactionDeterminism.test.ts 经公开入口覆盖；本文件保留为
 * 实现层单元测试（单元位 import 内部实现是正当实践）。
 *
 * 对 `ContextCompactor` 直接断言三条「无论实现怎么改都不能破」的契约：
 *  A. **确定性无损收缩**：只动空白——每条可收缩消息去掉全部空白字符后与原文一致
 *     （不删字符级事实），且幂等（收缩两次逐字节相同，prompt 前缀缓存不被破坏）；
 *  B. **工具轮配对**：折叠后每个 `role:'tool'` 消息前面必有携带其 `toolCallId` 的
 *     assistant 消息，且每条 `toolCall` 都有响应（OpenAI 兼容端点 400 的两条硬约束）；
 *  C. **钉住前导 system**：前导 system 消息原样保留在头部（常驻指令不折进摘要）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelMessage } from '../../src/index.ts';
import { ContextCompactor } from '../../src/kernel/context/compaction/contextCompactor.ts';
import { TokenEstimator } from '../../src/foundation/tokenEstimator.ts';

/** 去掉全部空白字符（「不删字符级事实」的判据基线）。 */
const stripWs = (s: string): string => s.replace(/\s+/g, '');

/** 构造第 i 轮：user → assistant(tool_call) → tool(result) → assistant(结论)。 */
const round = (i: number, messy: boolean): readonly ModelMessage[] => {
  const pad = messy ? '   \t' : '';
  const blanks = messy ? '\n\n\n\n' : '\n\n';
  return [
    {
      role: 'user',
      content: `任务 ${String(i)}：读取文件并汇总。${pad}${blanks}以上。`,
    },
    {
      role: 'assistant',
      content: `第 ${String(i)} 轮调用工具。`,
      toolCalls: [{ id: `call_${String(i)}`, name: 'read_file', arguments: { path: `f${String(i)}.ts` } }],
    },
    {
      role: 'tool',
      toolCallId: `call_${String(i)}`,
      content: messy ? `{\n    "line": ${String(i)},\n    "text": "内容 ${String(i)}"\n}` : `line ${String(i)}`,
    },
    { role: 'assistant', content: `第 ${String(i)} 轮结论。${pad}` },
  ];
}

const transcript = (rounds: number, messy: boolean): readonly ModelMessage[] => [
  { role: 'system', content: '常驻指令：保持谨慎，引用证据。' },
  ...Array.from({ length: rounds }, (_, i) => round(i + 1, messy)).flat(),
];

test('无损收缩：只动空白且幂等', async () => {
  const compactor = new ContextCompactor({
    maxTokens: 100_000,
    keepRecent: 6,
    deterministicShrink: true,
  });
  const messages = transcript(8, true);
  const first = await compactor.compact(messages, undefined, undefined, false);

  assert.equal(first.compacted, false, '预算充足时不应折叠历史');
  assert.ok(first.shrink !== undefined, '开启收缩时应有度量');
  assert.ok(first.shrink.savedBytes >= 0);
  assert.equal(first.messages.length, messages.length, '未折叠时不得增删消息');

  for (let i = 0; i < messages.length; i++) {
    const before = messages[i];
    const after = first.messages[i];
    assert.ok(before !== undefined && after !== undefined, `消息 ${String(i)} 缺失`);
    assert.equal(after.role, before.role, `消息 ${String(i)} 角色漂移`);
    assert.equal(
      stripWs(after.content),
      stripWs(before.content),
      `消息 ${String(i)} 丢失非空白字符`,
    );
  }

  // 幂等：对收缩产物再收缩一次，逐字节相同（单调 ⇒ 前缀缓存稳定）。
  const second = await compactor.compact(first.messages, undefined, undefined, false);
  assert.deepEqual(second.messages, first.messages);
});

test('折叠保持工具轮配对并钉住前导 system', async () => {
  const compactor = new ContextCompactor({
    maxTokens: 10_000,
    keepRecent: 2,
    deterministicShrink: true,
  });
  const result = await compactor.compact(transcript(12, false), undefined, undefined, true);

  assert.equal(result.compacted, true, 'force 折叠必须生效');
  const out = result.messages;

  // C：前导 system 原样钉在头部。
  assert.equal(out[0]?.role, 'system');
  assert.equal(out[0]?.content, '常驻指令：保持谨慎，引用证据。');

  // B：tool 消息必有前序 assistant 携带对应 toolCallId；toolCall 全部有响应。
  const pending = new Set<string>();
  for (const message of out) {
    if (message.role === 'assistant' && message.toolCalls !== undefined) {
      for (const call of message.toolCalls) pending.add(call.id);
    }
    if (message.role === 'tool') {
      const id = message.toolCallId;
      assert.ok(id !== undefined && pending.delete(id), `孤儿 tool 消息：${String(id)}`);
    }
  }
  assert.equal(pending.size, 0, '存在没有响应的 tool_calls');
});

test('R11/L 反例回归：keepRecent 覆盖全部消息时，被丢的最早用户请求进入摘要', async () => {
  const compactor = new ContextCompactor({
    maxTokens: 300,
    keepRecent: 6,
    deterministicShrink: true,
  });
  const messages: readonly ModelMessage[] = [
    { role: 'user', content: `任务目标-0 342 ${'x'.repeat(900)}` },
    { role: 'assistant', content: `答复-0 ${'y'.repeat(120)}` },
    { role: 'user', content: `任务目标-1 371 ${'x'.repeat(900)}` },
    { role: 'assistant', content: `答复-1 ${'y'.repeat(120)}` },
    { role: 'user', content: `任务目标-2 120 ${'x'.repeat(900)}` },
    { role: 'assistant', content: `答复-2 ${'y'.repeat(120)}` },
  ];
  const result = await compactor.compact(messages, undefined, undefined, false);
  assert.equal(result.compacted, true, '预算 539 必须触发压缩');
  const visible = JSON.stringify(result.messages);
  assert.ok(visible.includes('任务目标-0'), '首个用户请求必须经摘要存活（旧实现只留占位）');
  assert.equal(result.summary?.includes('任务目标-0'), true, '摘要字段同样保留首个请求');
});

test('R11/L P0 回归：no-head + 前导 system 时，常驻指令与首请求都保留且不超预算', async () => {
  const compactor = new ContextCompactor({
    maxTokens: 150,
    keepRecent: 10,
    deterministicShrink: true,
  });
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: '常驻指令：必须引用证据，不得省略。' },
    { role: 'user', content: `任务目标-0 ${'x'.repeat(160)}` },
    { role: 'assistant', content: `答复-0 ${'y'.repeat(80)}` },
    { role: 'user', content: `任务目标-1 ${'x'.repeat(160)}` },
    { role: 'assistant', content: `答复-1 ${'y'.repeat(80)}` },
    { role: 'user', content: `任务目标-2 ${'x'.repeat(160)}` },
    { role: 'assistant', content: `答复-2 ${'y'.repeat(80)}` },
  ];
  const result = await compactor.compact(messages, undefined, undefined, false);
  assert.equal(result.compacted, true);
  const visible = JSON.stringify(result.messages);
  assert.equal(result.messages[0]?.role, 'system', '前导 system 必须仍在最前面');
  assert.ok(visible.includes('常驻指令'), '常驻指令不得被丢');
  assert.ok(visible.includes('任务目标-0'), '首个用户请求不得被丢');
  const estimator = new TokenEstimator();
  const estimated = estimator.estimateMessages(result.messages);
  assert.ok(estimated <= 150, `no-head 回退不得超预算：实测 ${String(estimated)} > 150`);
});

test('新压缩器重新核对工具参数，不能沿用其他实例缓存的旧前缀', async () => {
  const options = { maxTokens: 10_000, keepRecent: 2, deterministicShrink: true };
  const args = { path: 'before.ts' };
  const messages = transcript(8, false).map(message =>
    message.toolCalls?.[0]?.id === 'call_1'
      ? { ...message, toolCalls: [{ id: 'call_1', name: 'read_file', arguments: args }] }
      : message);
  const before = await new ContextCompactor(options).compact(messages, undefined, undefined, true);
  assert.ok(before.state);
  assert.ok(before.state.compactedUpTo > 2);

  // 旧实例已用完这批输入。宿主复用对象构造另一个运行时，结果应与独立回放一致。
  args.path = 'after.ts';
  const next = new ContextCompactor(options);
  const replay = await next.compact(messages, before.state, undefined, false);
  assert.notEqual(replay.state?.headHash, before.state.headHash);
  const rebuilt = await next.compact(messages, undefined, undefined, true);
  const independent = await new ContextCompactor(options).compact(structuredClone(messages), undefined, undefined, true);
  assert.ok(rebuilt.state);
  assert.notEqual(rebuilt.state.headHash, before.state.headHash);
  assert.deepEqual(rebuilt.state, independent.state);
  assert.deepEqual(rebuilt.messages, independent.messages);
});
