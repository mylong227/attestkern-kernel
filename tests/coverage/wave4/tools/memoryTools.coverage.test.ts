/**
 * 覆盖补测：`adapters/tool/memory/` 三个模型面工具。
 *
 * 端口一律内存桩（不落盘、不调模型）：
 * - `rememberTool`：空 fact 拒绝、topic/importance 归一、完全重复回 duplicate（含
 *   带 expiresAt 的旧事实不参与去重）、同槽位冲突让旧值失效、写入事实字段；
 * - `workflowMemoryTool`：remember 的 steps 形状（1–50 条非空字符串）/ 去重后写入口 /
 *   recall 渲染与空结果 / 未知 action；
 * - `scratchpadTool`：write 校验与 tags 过滤、read 的 k 归一（默认/下限/上限/非数）、
 *   空清单、clear、非法 action。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import type { MemoryFact } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { MemoryFactPatch } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFactPatch.ts';
import type { LongTermMemoryPort } from '../../../../src/contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { ScratchpadNote } from '../../../../src/contracts/ports/memory/scratchpad/scratchpadNote.ts';
import type { ScratchpadPort } from '../../../../src/contracts/ports/memory/scratchpad/scratchpadPort.ts';
import type { WorkflowMemoryEntry } from '../../../../src/contracts/ports/memory/workflowMemory/workflowMemoryEntry.ts';
import type { WorkflowMemoryPort } from '../../../../src/contracts/ports/memory/workflowMemory/workflowMemoryPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { RememberTool } from '../../../../src/kernel/adapters/tool/memory/rememberTool.ts';
import { ScratchpadTool } from '../../../../src/kernel/adapters/tool/memory/scratchpadTool.ts';
import { WorkflowMemoryTool } from '../../../../src/kernel/adapters/tool/memory/workflowMemoryTool.ts';

const context = (): ToolContext => ({ sessionId: 'sess-1', workspaceRoot: 'C:/ws' });

const callOf = (id: string, args: Record<string, unknown>): ToolCall => ({
  id,
  name: 'test-tool',
  arguments: args,
});

const factOf = (id: string, text: string, expiresAt?: string): MemoryFact => ({
  id,
  text,
  importance: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
  sessionId: 'seed',
  source: 'consolidated',
  ...(expiresAt === undefined ? {} : { expiresAt }),
});

class StubMemory implements LongTermMemoryPort {
  public readonly name = 'stub-memory';
  public readonly facts: MemoryFact[];
  public readonly updates: { readonly id: string; readonly patch: MemoryFactPatch }[] = [];

  public constructor(initial: readonly MemoryFact[] = []) {
    this.facts = [...initial];
  }

  public get count(): number {
    return this.facts.length;
  }

  public remember(fact: MemoryFact): void {
    this.facts.push(fact);
  }

  public recall(): readonly MemoryFact[] {
    return this.facts;
  }

  public all(): readonly MemoryFact[] {
    return this.facts;
  }

  public get(id: string): MemoryFact | undefined {
    return this.facts.find((fact) => fact.id === id);
  }

  public update(id: string, patch: MemoryFactPatch): boolean {
    this.updates.push({ id, patch });
    return true;
  }

  public delete(): boolean {
    return true;
  }
}

test('remember：工具定义取自单一来源，fact 必填', () => {
  const tool = new RememberTool(new StubMemory());
  assert.equal(tool.definition.name, TOOL_NAMES.remember);
  assert.deepEqual(tool.definition.parameters.required, ['fact']);
  assert.deepEqual(Object.keys(tool.definition.parameters.properties), ['fact', 'topic', 'importance', 'validAt']);
});

test('remember：fact 缺失 / 空串 / 纯空白 ⇒ ok:false', async () => {
  const memory = new StubMemory();
  const tool = new RememberTool(memory);
  for (const args of [{}, { fact: '' }, { fact: '   ' }]) {
    const result = await tool.handle(callOf('c1', args), context());
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /fact 不能为空/u);
    assert.equal(result.callId, 'c1');
  }
  assert.equal(memory.count, 0);
});

test('remember：非字符串 fact 走 String 归一（数字被转成文本）', async () => {
  const memory = new StubMemory();
  const tool = new RememberTool(memory);
  const result = await tool.handle(callOf('c2', { fact: 42 }), context());
  assert.equal(result.ok, true);
  assert.equal(memory.facts.at(-1)?.text, '42');
});

test('remember：topic / importance 归一（缺省 3、下限 1、上限 5、四舍五入）', async () => {
  const memory = new StubMemory();
  const tool = new RememberTool(memory);
  const stored: { readonly result: Awaited<ReturnType<RememberTool['handle']>>; readonly fact: MemoryFact }[] = [];
  const cases: readonly { readonly args: Record<string, unknown>; readonly importance: number; readonly topic: string | undefined }[] = [
    { args: { fact: 'fact-default' }, importance: 3, topic: undefined },
    { args: { fact: 'fact-topic', topic: 'deploy', importance: 9 }, importance: 5, topic: 'deploy' },
    { args: { fact: 'fact-low', importance: -2 }, importance: 1, topic: undefined },
    { args: { fact: 'fact-round', importance: 3.6 }, importance: 4, topic: undefined },
    { args: { fact: 'fact-string', topic: 42, importance: '5' }, importance: 3, topic: undefined },
    { args: { fact: 'fact-infinity', importance: Number.POSITIVE_INFINITY }, importance: 5, topic: undefined },
  ];
  for (const entry of cases) {
    const result = await tool.handle(callOf('c', entry.args), context());
    assert.equal(result.ok, true);
    stored.push({ result, fact: memory.facts.at(-1) as MemoryFact });
  }
  for (const [index, entry] of stored.entries()) {
    assert.equal(entry.fact.importance, cases[index]?.importance, `case ${index}`);
    assert.equal(entry.fact.topic, cases[index]?.topic, `case ${index}`);
    assert.equal(entry.fact.sessionId, 'sess-1');
    assert.equal(entry.fact.source, 'tool');
    assert.match(entry.fact.createdAt, /^\d{4}-\d{2}-\d{2}T/u);
    const payload = JSON.parse(entry.result.output ?? '') as {
      readonly stored: boolean;
      readonly id: string;
      readonly count: number;
    };
    assert.deepEqual(payload, { stored: true, id: entry.fact.id, count: index + 1 });
  }
});

test('remember：归一化后完全重复 ⇒ stored:false + duplicateOf，带 expiresAt 的旧事实不参与去重', async () => {
  const memory = new StubMemory([
    factOf('dup-1', 'Deploy Port Is 8080'),
    factOf('expired-1', 'Deploy Port Is 8080', '2020-01-01T00:00:00.000Z'),
    factOf('other-1', 'unrelated fact'),
  ]);
  const tool = new RememberTool(memory);
  const result = await tool.handle(callOf('c9', { fact: '  deploy   port is 8080 ' }), context());
  assert.equal(result.ok, true);
  const payload = JSON.parse(result.output ?? '') as {
    readonly stored: boolean;
    readonly duplicateOf: string;
    readonly id: string;
    readonly count: number;
  };
  assert.equal(payload.stored, false);
  assert.equal(payload.duplicateOf, 'dup-1');
  assert.equal(payload.id, 'dup-1');
  assert.equal(payload.count, 3);
  assert.equal(memory.count, 3);
  assert.deepEqual(memory.updates, []);
});

test('remember：同槽位不同取值 ⇒ 旧值先失效再写新值；已失效/不同槽位不动', async () => {
  const memory = new StubMemory([
    factOf('port-1', '生产端口是 58217'),
    factOf('expired-1', '生产端口是 58217', '2020-01-01T00:00:00.000Z'),
    factOf('unrelated-1', '构建目标是 dist'),
  ]);
  const tool = new RememberTool(memory);
  const result = await tool.handle(callOf('c10', { fact: '生产端口是 58218' }), context());
  assert.equal(result.ok, true);
  assert.equal(memory.updates.length, 1);
  assert.equal(memory.updates[0]?.id, 'port-1');
  assert.match(memory.updates[0]?.patch.expiresAt ?? '', /^\d{4}-\d{2}-\d{2}T/u);
  assert.equal(memory.count, 4);
  const fresh = memory.facts.at(-1) as MemoryFact;
  assert.equal(fresh.text, '生产端口是 58218');
});

class StubWorkflowMemory implements WorkflowMemoryPort {
  public readonly remembered: { readonly task: string; readonly steps: readonly string[] }[] = [];
  public readonly recallCalls: { readonly task: string; readonly limit: number | undefined }[] = [];
  public recallResult: readonly WorkflowMemoryEntry[] = [];

  public async remember(task: string, steps: readonly string[]): Promise<void> {
    this.remembered.push({ task, steps });
  }

  public async recall(task: string, limit?: number): Promise<readonly WorkflowMemoryEntry[]> {
    this.recallCalls.push({ task, limit });
    return this.recallResult;
  }
}

const workflowEntry = (task: string, steps: readonly string[]): WorkflowMemoryEntry => ({
  id: `wf-${task.length}`,
  task,
  steps,
  at: '2026-01-01T00:00:00.000Z',
});

test('workflow_memory：定义与 task 必填', async () => {
  const memory = new StubWorkflowMemory();
  const tool = new WorkflowMemoryTool(memory);
  assert.equal(tool.definition.name, TOOL_NAMES.workflowMemory);
  assert.deepEqual(tool.definition.parameters.required, ['action', 'task']);
  const result = await tool.handle(callOf('w0', { action: 'remember', task: '   ' }), context());
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /task 不能为空/u);
  const missing = await tool.handle(callOf('w0b', { action: 'remember' }), context());
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? '', /task 不能为空/u);
  assert.equal(memory.remembered.length, 0);
});

test('workflow_memory：remember 的 steps 形状校验（非数组 / 空 / 超 50 / 非字符串 / 空串）', async () => {
  const tool = new WorkflowMemoryTool(new StubWorkflowMemory());
  const bad: readonly unknown[] = [
    undefined,
    'step',
    [],
    Array.from({ length: 51 }, () => 'x'),
    [1],
    ['ok', ''],
    ['ok', '   '],
  ];
  for (const steps of bad) {
    const result = await tool.handle(callOf('w1', { action: 'remember', task: 't', steps }), context());
    assert.equal(result.ok, false, JSON.stringify(steps));
    assert.match(result.error ?? '', /steps/u);
  }
});

test('workflow_memory：remember 成功写入口并回执步数与任务前缀', async () => {
  const memory = new StubWorkflowMemory();
  const tool = new WorkflowMemoryTool(memory);
  const task = 'a'.repeat(100);
  const result = await tool.handle(
    callOf('w2', { action: 'remember', task, steps: ['  read_file ', 'edit'] }),
    context(),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(memory.remembered, [{ task, steps: ['read_file', 'edit'] }]);
  assert.match(result.output ?? '', /已记录 workflow：2 步/u);
  assert.ok((result.output ?? '').includes('a'.repeat(80)));
  assert.equal((result.output ?? '').includes('a'.repeat(81)), false);
});

test('workflow_memory：recall 渲染轨迹（任务截断 120）与空结果', async () => {
  const memory = new StubWorkflowMemory();
  memory.recallResult = [
    workflowEntry('first-task', ['read_file', 'edit']),
    workflowEntry('b'.repeat(140), ['shell']),
  ];
  const tool = new WorkflowMemoryTool(memory);
  const result = await tool.handle(callOf('w3', { action: 'recall', task: 'find' }), context());
  assert.equal(result.ok, true);
  assert.match(result.output ?? '', /- first-task\n  → read_file → edit/u);
  assert.ok((result.output ?? '').includes('b'.repeat(120)));
  assert.equal((result.output ?? '').includes('b'.repeat(121)), false);
  assert.deepEqual(memory.recallCalls, [{ task: 'find', limit: 3 }]);

  memory.recallResult = [];
  const empty = await tool.handle(callOf('w4', { action: 'recall', task: 'find' }), context());
  assert.equal(empty.ok, true);
  assert.match(empty.output ?? '', /没有找到相似的成功 workflow/u);
});

test('workflow_memory：未知 / 缺失 action ⇒ ok:false', async () => {
  const tool = new WorkflowMemoryTool(new StubWorkflowMemory());
  for (const action of ['delete', undefined]) {
    const result = await tool.handle(callOf('w5', { action, task: 't' }), context());
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /未知 action/u);
  }
});

class StubScratchpad implements ScratchpadPort {
  public readonly name = 'stub-scratchpad';
  public readonly appended: { readonly text: string; readonly tags: readonly string[] | undefined }[] = [];
  public readonly recentCalls: (number | undefined)[] = [];
  public notes: readonly ScratchpadNote[] = [];
  public appendResult: ScratchpadNote | undefined;
  public cleared = false;

  public append(text: string, tags?: readonly string[]): ScratchpadNote | undefined {
    this.appended.push({ text, tags });
    return this.appendResult;
  }

  public recent(k?: number): readonly ScratchpadNote[] {
    this.recentCalls.push(k);
    return this.notes;
  }

  public latest(): ScratchpadNote | undefined {
    return this.notes[0];
  }

  public clear(): void {
    this.cleared = true;
  }
}

const noteOf = (id: string, text: string, tags?: readonly string[]): ScratchpadNote => ({
  id,
  at: '2026-01-01T00:00:00.000Z',
  text,
  ...(tags === undefined ? {} : { tags }),
});

test('scratchpad：定义与 write 校验（缺 text / 非字符串 / 空白）', async () => {
  const pad = new StubScratchpad();
  const tool = new ScratchpadTool(pad);
  assert.equal(tool.definition.name, TOOL_NAMES.scratchpad);
  assert.deepEqual(tool.definition.parameters.required, ['action']);
  for (const args of [{ action: 'write' }, { action: 'write', text: 5 }, { action: 'write', text: '  ' }]) {
    const result = await tool.handle(callOf('s0', args));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /write 需要 text/u);
  }
  assert.equal(pad.appended.length, 0);
});

test('scratchpad：write 过滤 tags、透传正文；写盘失败回 fail-soft', async () => {
  const pad = new StubScratchpad();
  const tool = new ScratchpadTool(pad);
  pad.appendResult = noteOf('n1', 'handoff');
  const ok = await tool.handle(callOf('s1', { action: 'write', text: '交接', tags: ['a', 2, 'b'] }));
  assert.equal(ok.ok, true);
  assert.deepEqual(pad.appended, [{ text: '交接', tags: ['a', 'b'] }]);
  assert.match(ok.output ?? '', /已记录便签 n1/u);

  pad.appendResult = undefined;
  const failed = await tool.handle(callOf('s2', { action: 'write', text: 'x', tags: 'not-array' }));
  assert.equal(failed.ok, false);
  assert.deepEqual(pad.appended.at(-1), { text: 'x', tags: undefined });
  assert.match(failed.error ?? '', /便签写盘失败/u);
});

test('scratchpad：read 的 k 归一（缺省 10 / 下限 1 / 上限 50 / 非数回落）', async () => {
  const pad = new StubScratchpad();
  const tool = new ScratchpadTool(pad);
  const cases: readonly { readonly k: unknown; readonly expected: number }[] = [
    { k: undefined, expected: 10 },
    { k: '5', expected: 5 },
    { k: Number.NaN, expected: 10 },
    { k: Number.POSITIVE_INFINITY, expected: 10 },
    { k: 0, expected: 1 },
    { k: -3, expected: 1 },
    { k: 3.9, expected: 3 },
    { k: 100, expected: 50 },
  ];
  for (const entry of cases) {
    await tool.handle(callOf('s3', { action: 'read', k: entry.k }));
    assert.equal(pad.recentCalls.at(-1), entry.expected, String(entry.k));
  }
});

test('scratchpad：read 空清单与带/不带 tags 的渲染', async () => {
  const pad = new StubScratchpad();
  const tool = new ScratchpadTool(pad);
  pad.notes = [];
  const empty = await tool.handle(callOf('s4', { action: 'read' }));
  assert.equal(empty.ok, true);
  assert.match(empty.output ?? '', /暂无便签/u);

  pad.notes = [
    noteOf('n3', 'third', ['a', 'b']),
    noteOf('n2', 'second', []),
    noteOf('n1', 'first'),
  ];
  const listed = await tool.handle(callOf('s5', { action: 'read' }));
  assert.equal(listed.ok, true);
  assert.equal(
    listed.output,
    [
      '2026-01-01T00:00:00.000Z [a,b] third',
      '2026-01-01T00:00:00.000Z second',
      '2026-01-01T00:00:00.000Z first',
    ].join('\n'),
  );
});

test('scratchpad：clear 与非法 action', async () => {
  const pad = new StubScratchpad();
  const tool = new ScratchpadTool(pad);
  const cleared = await tool.handle(callOf('s6', { action: 'clear' }));
  assert.equal(cleared.ok, true);
  assert.equal(pad.cleared, true);
  assert.match(cleared.output ?? '', /已清空便签/u);

  for (const action of ['delete', undefined]) {
    const result = await tool.handle(callOf('s7', { action }));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /action 必须是 write \| read \| clear/u);
  }
});
