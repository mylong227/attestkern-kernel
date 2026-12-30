/**
 * 单元测试：批级事件暂存器（模型调用序提交、回滚墓碑过滤、异常清空）。
 *
 * 这些判据钉住的是可重放性前提：并行工具批内的事件物理顺序必须等于模型给出的调用序，
 * 而不是完成序；同时成功回滚只允许留下自包含墓碑。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolCallStager } from '../../src/kernel/core/loop/toolCallStager.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

const call = (id: string, name: string): ToolCall => ({ id, name, arguments: {} });

test('异常退出时能识别已暂存的调用，普通写入错误不能被审计分支吞掉', () => {
  const pending = new ToolCallStager();
  const tool = call('write', 'write_file');
  pending.stage(tool.id, { kind: 'toolResult', run: () => {} });
  assert.equal(pending.hasToolCall(tool.id), false);
  pending.stage(tool.id, { kind: 'toolCall', run: () => assert.fail('append failed') });
  assert.equal(pending.hasToolCall(tool.id), true);
  assert.throws(() => pending.flush(tool, 'failure'), /append failed/);
  assert.equal(pending.hasToolCall(tool.id), false);
  assert.equal(pending.hasToolResult(tool.id), false);
});

test('tool-call-stager: 按调用序 flush，同一调用的动作保持发生序', () => {
  const stager = new ToolCallStager();
  const order: string[] = [];
  const first = call('c1', 'read_file');
  const second = call('c2', 'write_file');
  stager.stage(first.id, { kind: 'toolCall', run: () => order.push('c1-call') });
  stager.stage(second.id, { kind: 'toolCall', run: () => order.push('c2-call') });
  stager.stage(first.id, { kind: 'toolResult', run: () => order.push('c1-result') });
  stager.stage(second.id, { kind: 'toolResult', run: () => order.push('c2-result') });

  stager.flush(second, 'success');
  stager.flush(first, 'success');
  assert.deepEqual(order, ['c2-call', 'c2-result', 'c1-call', 'c1-result']);
});

test('tool-call-stager: 成功回滚只落墓碑，其余动作丢弃', () => {
  const stager = new ToolCallStager();
  const order: string[] = [];
  const rollback = call('r1', 'rollback');
  stager.stage(rollback.id, { kind: 'toolCall', run: () => order.push('call') });
  stager.stage(rollback.id, { kind: 'toolResult', run: () => order.push('result') });
  stager.stage(rollback.id, { kind: 'rollback', run: () => order.push('tombstone') });

  stager.flush(rollback, 'success');
  assert.deepEqual(order, ['tombstone']);
});

test('tool-call-stager: 失败回滚保留普通配对（未截断）', () => {
  const stager = new ToolCallStager();
  const order: string[] = [];
  const rollback = call('r2', 'rollback');
  stager.stage(rollback.id, { kind: 'toolCall', run: () => order.push('call') });
  stager.stage(rollback.id, { kind: 'toolResult', run: () => order.push('result') });

  stager.flush(rollback, 'failure');
  assert.deepEqual(order, ['call', 'result']);
});

test('tool-call-stager: hasToolResult 只认结果；clear 后不跨批泄漏', () => {
  const stager = new ToolCallStager();
  const c = call('c3', 'read_file');
  stager.stage(c.id, { kind: 'toolCall', run: () => undefined });
  assert.equal(stager.hasToolResult(c.id), false);
  stager.stage(c.id, { kind: 'toolResult', run: () => undefined });
  assert.equal(stager.hasToolResult(c.id), true);

  stager.clear();
  assert.equal(stager.hasToolResult(c.id), false);
  const order: string[] = [];
  stager.flush(c, 'success');
  assert.deepEqual(order, []);
});

test('tool-call-stager: retain 只保留回滚点之后的调用（成功回滚丢弃前缀暂存）', () => {
  const stager = new ToolCallStager();
  const order: string[] = [];
  const write = call('w1', 'write_file');
  const rollback = call('r3', 'rollback');
  stager.stage(write.id, { kind: 'toolCall', run: () => order.push('write-call') });
  stager.stage(write.id, { kind: 'toolResult', run: () => order.push('write-result') });
  stager.stage(rollback.id, { kind: 'rollback', run: () => order.push('tombstone') });
  stager.retain(new Set([rollback.id]));
  stager.flush(write, 'success');
  stager.flush(rollback, 'success');
  assert.deepEqual(order, ['tombstone'], '回滚点之前的写入事件必须被丢弃');
});
