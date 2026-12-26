/**
 * 覆盖补收口（批次 400b）：`context/contextAssembler.ts` 残余分支。
 *
 * 基线（rows11）：2 语句 / 7 分支。补的是：增量投影缓存的前缀漂移判否、只有签名没有
 * reasoning 文本的 thinking 块、以及 tool_call flush 时「无 reasoning / 有 reasoning」
 * 两种 thinking 一致性路径。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { ContextAssembler } from '../../../../src/kernel/context/contextAssembler.ts';

let counter = 0;

const eventOf = (type: SessionEvent['type'], payload: unknown): SessionEvent => {
  counter += 1;
  return {
    id: `e-400b-${String(counter)}`,
    type,
    sessionId: 'sess-400b',
    timestamp: '2026-12-06T00:00:00.000Z',
    payload,
  };
};

test('增量投影：前缀事件对象改变 ⇒ 拒绝复用并整体重建', () => {
  const assembler = new ContextAssembler();
  const first = eventOf('assistant', { content: '第一段' });
  assembler.build([first]);
  const rewritten = eventOf('assistant', { content: '第一段（改写）' });
  const second = eventOf('user', { content: '追加' });
  const messages = assembler.build([rewritten, second]);
  assert.deepEqual(
    messages.map((message) => message.content),
    ['第一段（改写）', '追加'],
  );
});

test('只有 thinking 签名没有 reasoning 文本 ⇒ thinking 块只带 signature', () => {
  const assembler = new ContextAssembler();
  const messages = assembler.build([
    eventOf('assistant', { content: '答复', reasoningSignature: 'sig-only' }),
  ]);
  assert.deepEqual(messages[0]?.thinking, { signature: 'sig-only' });
  assert.equal(messages[0]?.reasoningContent, undefined);
});

test('tool_call 前无 reasoning ⇒ flush 的 assistant 不注入 thinking 字段', () => {
  const assembler = new ContextAssembler();
  const messages = assembler.build([
    eventOf('tool_call', { callId: 'c1', name: 'read_file', args: { path: 'a.ts' } }),
    eventOf('tool_result', { callId: 'c1', ok: true, output: 'ok' }),
  ]);
  const assistant = messages.find((message) => message.toolCalls !== undefined);
  assert.ok(assistant !== undefined);
  assert.equal(assistant.reasoningContent, undefined);
  assert.equal(assistant.thinking, undefined);
});

test('tool_call 前有 reasoning ⇒ flush 的 assistant 回传 reasoning_content', () => {
  const assembler = new ContextAssembler();
  const messages = assembler.build([
    eventOf('reasoning', { content: '先想一下' }),
    eventOf('tool_call', { callId: 'c2', name: 'read_file', args: { path: 'a.ts' } }),
    eventOf('tool_result', { callId: 'c2', ok: true, output: 'ok' }),
  ]);
  const assistant = messages.find((message) => message.toolCalls !== undefined);
  assert.equal(assistant?.reasoningContent, '先想一下');
  assert.deepEqual(assistant?.thinking, { text: '先想一下' });
});
