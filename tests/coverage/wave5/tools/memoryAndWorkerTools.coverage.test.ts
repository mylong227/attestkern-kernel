/**
 * 覆盖补测：`recallTool.ts`（长期记忆召回）、`delegateTool.ts`（外部 worker 委派）。
 *
 * 端口全部为桩（不读盘、不起子进程）；覆盖参数归一、可选字段、成功/失败/异常三条路径。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { RecallTool } from '../../../../src/kernel/adapters/tool/memory/recallTool.ts';
import { DelegateTool } from '../../../../src/kernel/autonomy/tools/workflow/delegateTool.ts';
import type { LongTermMemoryPort } from '../../../../src/contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryFact } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { MemoryFactPatch } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFactPatch.ts';
import type { WorkerOrchestrator } from '../../../../src/kernel/worker/workerOrchestrator.ts';
import type { WorkerResult } from '../../../../src/contracts/ports/worker/worker.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

class StubMemory implements LongTermMemoryPort {
  public readonly name = 'stub-memory';
  public readonly recalls: { query: string; k: number }[] = [];

  public constructor(private readonly facts: readonly MemoryFact[]) {}

  public remember(): void {
    // 本测试只读。
  }

  public recall(query: string, k: number): readonly MemoryFact[] {
    this.recalls.push({ query, k });
    return this.facts.slice(0, k);
  }

  public all(): readonly MemoryFact[] {
    return this.facts;
  }

  public get count(): number {
    return this.facts.length;
  }

  public get(): undefined {
    return undefined;
  }

  public update(_id: string, _patch: MemoryFactPatch): boolean {
    return false;
  }

  public delete(): boolean {
    return false;
  }
}

const fact = (overrides: Partial<MemoryFact> = {}): MemoryFact => ({
  id: 'f1',
  text: '项目约定用 pnpm',
  topic: 'convention',
  importance: 4,
  createdAt: '2026-01-01T00:00:00.000Z',
  sessionId: 's1',
  source: 'tool',
  ...overrides,
});

const context: ToolContext = { sessionId: 'sess', workspaceRoot: process.cwd() };
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: 'call-1', name, arguments: args });

test('recall：工具定义 query 必填；空 query（含空白）失败', async () => {
  const tool = new RecallTool(new StubMemory([]));
  assert.equal(tool.definition.name, 'recall');
  assert.deepEqual(tool.definition.parameters.required, ['query']);
  for (const query of [undefined, '', '   ']) {
    const result = await tool.handle(call('recall', { query }), context);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'query 不能为空');
  }
});

test('recall：缺省 limit=5；非法值回落默认；显式值夹到 [1, 50]', async () => {
  const memory = new StubMemory([fact()]);
  const tool = new RecallTool(memory);
  await tool.handle(call('recall', { query: 'pnpm' }), context);
  await tool.handle(call('recall', { query: 'pnpm', limit: 'x' }), context);
  await tool.handle(call('recall', { query: 'pnpm', limit: 0 }), context);
  await tool.handle(call('recall', { query: 'pnpm', limit: 999 }), context);
  assert.deepEqual(memory.recalls, [
    { query: 'pnpm', k: 5 },
    { query: 'pnpm', k: 5 },
    { query: 'pnpm', k: 1 },
    { query: 'pnpm', k: 50 },
  ]);
});

test('recall：命中字段（topic/text/importance）与可选 trust/expiresAt 如实回传', async () => {
  // 过期过滤按真实时钟进行：固定系统时间，夹具里的 expiresAt 到期后本用例不能变成时间炸弹。
  vi.useFakeTimers({ now: new Date('2026-06-01T00:00:00.000Z') });
  try {
    const memory = new StubMemory([
      fact({ id: 'a', trust: 'untrusted', expiresAt: '2027-01-01T00:00:00.000Z' }),
      fact({ id: 'b', text: '第二条', topic: undefined, importance: 2 }),
    ]);
    const tool = new RecallTool(memory);
    const result = await tool.handle(call('recall', { query: '约定' }), context);
    assert.equal(result.ok, true);
    assert.deepEqual(JSON.parse(String(result.output)), {
      count: 2,
      results: [
        {
          topic: 'convention',
          text: '项目约定用 pnpm',
          importance: 4,
          trust: 'untrusted',
          expiresAt: '2027-01-01T00:00:00.000Z',
        },
        { text: '第二条', importance: 2 },
      ],
    });
  } finally {
    vi.useRealTimers();
  }
});

test('delegate：定义 worker/task 必填；成功输出加 worker 前缀', async () => {
  const calls: unknown[] = [];
  const orchestrator = {
    delegate: (task: unknown, workspaceRoot: string, signal?: AbortSignal) => {
      calls.push({ task, workspaceRoot, signal });
      return Promise.resolve({ ok: true, output: 'done' } as WorkerResult);
    },
  } as unknown as WorkerOrchestrator;
  const tool = new DelegateTool(orchestrator);
  assert.equal(tool.definition.name, 'delegate');
  assert.deepEqual(tool.definition.parameters.required, ['worker', 'task']);
  const controller = new AbortController();
  const result = await tool.handle(call('delegate', { worker: 'cli', task: '跑测试' }), {
    ...context,
    signal: controller.signal,
  });
  assert.deepEqual(result, { callId: 'call-1', ok: true, output: '[cli] done' });
  assert.deepEqual(calls[0], {
    task: { worker: 'cli', task: '跑测试' },
    workspaceRoot: process.cwd(),
    signal: controller.signal,
  });
});

test('delegate：worker 失败 ⇒ 原因进 error（不只放 output）', async () => {
  const orchestrator = {
    delegate: () => Promise.resolve({ ok: false, output: '退出码 1: 编译失败' } as WorkerResult),
  } as unknown as WorkerOrchestrator;
  const tool = new DelegateTool(orchestrator);
  const result = await tool.handle(call('delegate', { worker: 'cli', task: 'x' }), context);
  assert.equal(result.ok, false);
  assert.equal(result.output, undefined);
  assert.equal(result.error, '[cli] 退出码 1: 编译失败');
});

test('delegate：参数缺省为空串；编排器抛错 ⇒ ErrorMessage 归一', async () => {
  const orchestrator = {
    delegate: (task: { worker: string; task: string }) => {
      assert.deepEqual(task, { worker: '', task: '' });
      throw new Error('registry exploded');
    },
  } as unknown as WorkerOrchestrator;
  const tool = new DelegateTool(orchestrator);
  const result = await tool.handle(call('delegate', {}), context);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'registry exploded');
});
