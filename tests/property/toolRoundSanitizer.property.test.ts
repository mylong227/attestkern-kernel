/**
 * ToolRoundSanitizer 属性判据（M53）：任意破损历史 ⇒ 输出满足两条协议强约束
 * （tool 紧邻 assistant.tool_calls 认领 + assistant 的全部 toolCalls 均有紧邻响应）。
 * 审计分区七 P1：旧实现只查 id 在集合、不查位置邻接 ⇒ 破损历史仍 400。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolRoundSanitizer } from '../../src/kernel/util/toolRoundSanitizer.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/model.ts';

/** 破损历史构造器（重复响应 / 非紧邻响应 / 断链 toolCalls 三类违规的确定性混合）。 */
test('同轮重复响应终止配对，仅保留第一次结果', () => {
  const first = { id: 'a', name: 'read_file', arguments: {} };
  const next = { id: 'b', name: 'read_file', arguments: {} };
  const assistant: ModelMessage = { role: 'assistant', content: '', toolCalls: [first, next] };
  const result: ModelMessage = { role: 'tool', content: 'original', toolCallId: 'a' };
  const sanitized = ToolRoundSanitizer.sanitizeToolRounds([
    assistant, result, { ...result, content: 'duplicate' }, { ...result, toolCallId: 'b' },
  ]);
  assert.deepEqual(sanitized, [{ ...assistant, toolCalls: [first] }, result]);
});

const brokenHistory = (seed: number): readonly ModelMessage[] => {
  const toolId = (n: number): string => `id-${String(n + seed)}`;
  const base: ModelMessage[] = [
    {
      role: 'assistant',
      content: 'using tools',
      toolCalls: [
        { id: toolId(1), name: 'a', arguments: {} },
        { id: toolId(2), name: 'b', arguments: {} },
      ],
    } as unknown as ModelMessage,
    { role: 'tool', toolCallId: toolId(1), content: 'r1' } as unknown as ModelMessage,
    { role: 'user', content: 'hi' } as unknown as ModelMessage,
    // 重复响应（协议上 id 必须唯一）。
    { role: 'tool', toolCallId: toolId(1), content: 'dup' } as unknown as ModelMessage,
    {
      role: 'assistant',
      content: 'again',
      toolCalls: [{ id: toolId(2), name: 'b', arguments: {} }],
    } as unknown as ModelMessage,
    // tool 响应隔了 user 再出现（非紧邻）。
    { role: 'tool', toolCallId: toolId(2), content: 'late' } as unknown as ModelMessage,
  ];
  return seed % 2 === 0 ? base : [...base].reverse();
};

test('属性：任意破损历史 ⇒ 输出中 tool 消息紧邻其 assistant、id 唯一、assistant 全响应', () => {
  for (let seed = 0; seed < 64; seed += 1) {
    const messages = seed % 3 === 0
      ? [...brokenHistory(seed), ...brokenHistory(seed + 1)]
      : brokenHistory(seed);
    const out = ToolRoundSanitizer.sanitizeToolRounds(messages);
    const seenToolIds = new Set<string>();
    for (let i = 0; i < out.length; i += 1) {
      const m = out[i] as ModelMessage & { toolCallId?: string; toolCalls?: { id: string }[] };
      if (m.role === 'tool') {
        assert.ok(m.toolCallId !== undefined, 'kept tool messages must have ids');
        assert.ok(!seenToolIds.has(m.toolCallId), `tool id ${String(m.toolCallId)} must be unique in output`);
        seenToolIds.add(m.toolCallId);
        // 紧邻前驱必须是声明了该 id 的 assistant。
        const prev = out[i - 1] as ModelMessage & { toolCalls?: { id: string }[] } | undefined;
        assert.ok(
          prev !== undefined &&
            prev.role === 'assistant' &&
            prev.toolCalls?.some((tc) => tc.id === m.toolCallId) === true,
          `tool ${String(m.toolCallId)} must be adjacent to its assistant`,
        );
      }
      // assistant 声明的每个 id 都必须有紧邻 tool 响应。
      if (m.role === 'assistant' && m.toolCalls !== undefined) {
        for (const tc of m.toolCalls) {
          const next = out[i + 1] as ModelMessage & { toolCallId?: string } | undefined;
          assert.ok(
            next !== undefined && next.role === 'tool' && next.toolCallId === tc.id,
            `assistant toolCall ${String(tc.id)} must have adjacent response`,
          );
        }
      }
    }
  }
});
