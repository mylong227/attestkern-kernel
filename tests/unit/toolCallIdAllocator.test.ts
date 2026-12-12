/**
 * ToolCallIdAllocator（M51 模型适配器收敛单一真源）：实例级单调、跨步/跨响应唯一。
 * 单次授权台账按 `dec:<callId>` 签发——合成 id 跨步复现即 duplicate fail-closed 拒绝。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolCallIdAllocator } from '../../src/kernel/adapters/model/toolCallIdAllocator.ts';
import { GeminiWire } from '../../src/kernel/adapters/model/geminiWire.ts';

test('ToolCallIdAllocator：实例级单调递增、跨调用唯一、前缀可区分通路', () => {
  const allocator = new ToolCallIdAllocator();
  const a = allocator.alloc('stream-tool');
  const b = allocator.alloc('stream-tool');
  const c = allocator.alloc('anthropic-tool');
  assert.notEqual(a, b);
  assert.notEqual(b, c);
  assert.ok(a.startsWith('stream-tool-'));
  assert.ok(c.startsWith('anthropic-tool-'));
  // 两次 alloc 的序号严格递增（解析尾数字比较）。
  const seq = (id: string): number => Number(id.slice(id.lastIndexOf('-') + 1));
  assert.ok(seq(a) < seq(b) && seq(b) < seq(c));
});

test('R4/p21-1：两个分配器（两实例 / 两个 runtime）产出的 id 域不相交', () => {
  const first = new ToolCallIdAllocator();
  const second = new ToolCallIdAllocator();
  const left = new Set(Array.from({ length: 5 }, () => first.alloc('llamacpp-tool')));
  for (let index = 0; index < 5; index += 1) {
    const id = second.alloc('llamacpp-tool');
    assert.equal(left.has(id), false, `两个实例的合成 id 不得相撞：${id}`);
    // 字符集合法（字母数字与 -）：授权台账 key / HTTP 头 / URL 都能承载。
    assert.match(id, /^[A-Za-z0-9_-]+$/u);
  }
});

test('Gemini wire 显式要求 allocator（静态签名接线面）', () => {
  const call = GeminiWire.toolCallOf({ name: 'read_file' }, new ToolCallIdAllocator());
  assert.ok(call !== undefined);
  assert.ok(call.id.startsWith('gemini-tool-'));
});

test('Gemini：显式 id 原样保留、缺 id 走分配器', () => {
  const allocator = new ToolCallIdAllocator();
  const explicit = GeminiWire.toolCallOf({ name: 'f', id: 'srv-1' }, allocator);
  assert.equal(explicit?.id, 'srv-1');
  const synthesized = GeminiWire.toolCallOf({ name: 'f' }, allocator);
  assert.ok(synthesized !== undefined && synthesized.id.startsWith('gemini-tool-'));
  // 同一分配器连续合成不重复。
  const second = GeminiWire.toolCallOf({ name: 'f' }, allocator);
  assert.notEqual(synthesized?.id, second?.id);
});
