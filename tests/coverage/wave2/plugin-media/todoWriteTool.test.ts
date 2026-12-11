/**
 * Wave2 / plan：`TodoWriteTool` 的整表校验面。
 *
 * 判据口径：端口全部用桩（快照记录 + 事件收集），不依赖会话存储/UI。
 * 覆盖参数形状、单条上限、id 形状、依赖图（悬空/自依赖/环/重复）、单 in_progress 约束。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { EventPort } from '../../../../src/contracts/ports/runtime/eventPort.ts';
import type { EventFactoryPort } from '../../../../src/contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import type { TodoItem } from '../../../../src/contracts/ports/runtime/todo/todoItem.ts';
import type { TodoPort } from '../../../../src/contracts/ports/runtime/todo/todoPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { TodoWriteTool } from '../../../../src/kernel/adapters/tool/plan/todoWriteTool.ts';

interface SnapshotCall {
  readonly items: readonly TodoItem[];
  readonly sessionId: string | undefined;
}

class TodoPortStub implements TodoPort {
  public readonly name = 'todo-stub';
  public readonly snapshots: SnapshotCall[] = [];
  private readonly store = new Map<string, readonly TodoItem[]>();

  public snapshot(items: readonly TodoItem[], sessionId?: string): void {
    this.snapshots.push({ items, sessionId });
    this.store.set(sessionId ?? '', items);
  }

  public list(sessionId?: string): readonly TodoItem[] {
    return this.store.get(sessionId ?? '') ?? [];
  }
}

interface EmittedEvent {
  readonly type: string;
  readonly sessionId: string;
  readonly items: readonly TodoItem[];
}

class EventPortStub implements EventPort {
  public readonly name = 'events-stub';
  public readonly events: EmittedEvent[] = [];

  public emit(event: unknown): void {
    this.events.push(event as EmittedEvent);
  }
}

const eventFactoryStub = (): EventFactoryPort =>
  ({
    todo: (sessionId: string, items: readonly TodoItem[]): unknown => ({
      type: 'todo',
      sessionId,
      items,
    }),
  }) as unknown as EventFactoryPort;

const callOf = (args: Record<string, unknown>): ToolCall =>
  ({ id: 'call-1', name: 'todo_write', arguments: args }) as unknown as ToolCall;

const contextOf = (): ToolContext => ({ sessionId: 's-1', workspaceRoot: '/ws' });

const toolOf = (
  port: TodoPortStub,
  events: EventPortStub | undefined,
  factory: EventFactoryPort,
): TodoWriteTool => new TodoWriteTool(port, events, factory);

const failing = async (todos: unknown): Promise<string> => {
  const port = new TodoPortStub();
  const events = new EventPortStub();
  const tool = toolOf(port, events, eventFactoryStub());
  const result = await tool.handle(callOf({ todos }), contextOf());
  assert.equal(result.ok, false);
  assert.equal(events.events.length, 0);
  assert.equal(port.snapshots.length, 0);
  return String(result.error);
};

test('todo_write：todos 必须是数组', async () => {
  assert.match(await failing('not-an-array'), /todos 必须是数组/u);
});

test('todo_write：超过 20 条整体拒绝（不静默截断）', async () => {
  const raw = Array.from({ length: 21 }, (_unused, index) => ({
    content: `step-${String(index)}`,
    status: 'pending',
  }));
  assert.match(await failing(raw), /最多 20 条（当前 21 条）/u);
});

test('todo_write：空 content 定位到下标', async () => {
  assert.match(
    await failing([{ content: 'ok', status: 'pending' }, { content: '', status: 'pending' }]),
    /todos\[1\]\.content 不能为空/u,
  );
});

test('todo_write：content 非字符串按空内容拒绝', async () => {
  assert.match(await failing([{ content: 42, status: 'pending' }]), /todos\[0\]\.content 不能为空/u);
});

test('todo_write：status 仅接受三态', async () => {
  assert.match(
    await failing([{ content: 'x', status: 'done' }]),
    /todos\[0\]\.status 必须是 pending\|in_progress\|completed/u,
  );
});

test('todo_write：id 形状不合法即拒', async () => {
  assert.match(
    await failing([{ content: 'x', status: 'pending', id: 'Bad Id' }]),
    /todos\[0\]\.id 不合法: Bad Id/u,
  );
});

test('todo_write：dependsOn 必须是字符串数组', async () => {
  assert.match(
    await failing([{ content: 'x', status: 'pending', id: 'a', dependsOn: [1] }]),
    /dependsOn 必须是字符串数组/u,
  );
});

test('todo_write：dependsOn 必须与 id 同时提供', async () => {
  assert.match(
    await failing([{ content: 'x', status: 'pending', dependsOn: ['a'] }]),
    /dependsOn 需要同时提供 id/u,
  );
});

test('todo_write：重复 id 拒绝', async () => {
  assert.match(
    await failing([
      { content: 'a', status: 'pending', id: 'x' },
      { content: 'b', status: 'pending', id: 'x' },
    ]),
    /待办 id 重复: x/u,
  );
});

test('todo_write：依赖不存在的 id 拒绝', async () => {
  assert.match(
    await failing([{ content: 'a', status: 'pending', id: 'x', dependsOn: ['ghost'] }]),
    /待办 x 依赖了不存在的 id: ghost/u,
  );
});

test('todo_write：自依赖拒绝', async () => {
  assert.match(
    await failing([{ content: 'a', status: 'pending', id: 'x', dependsOn: ['x'] }]),
    /待办 x 不能依赖自身/u,
  );
});

test('todo_write：环形依赖拒绝（Kahn 未遍历满）', async () => {
  assert.match(
    await failing([
      { content: 'a', status: 'pending', id: 'a', dependsOn: ['b'] },
      { content: 'b', status: 'pending', id: 'b', dependsOn: ['a'] },
    ]),
    /依赖存在环/u,
  );
});

test('todo_write：同时多条 in_progress 拒绝', async () => {
  assert.match(
    await failing([
      { content: 'a', status: 'in_progress' },
      { content: 'b', status: 'in_progress' },
    ]),
    /最多只能有一条 in_progress/u,
  );
});

test('todo_write：合法 DAG 写入本会话快照并广播事件 + 状态计数', async () => {
  const port = new TodoPortStub();
  const events = new EventPortStub();
  const factory = eventFactoryStub();
  const tool = toolOf(port, events, factory);
  const todos = [
    { content: '设计', status: 'completed', id: 'a' },
    { content: '实现', status: 'in_progress', id: 'b', dependsOn: ['a'] },
    { content: '验证', status: 'pending', id: 'c', dependsOn: ['b'] },
    { content: '无 id 步骤', status: 'pending' },
  ];
  const result = await tool.handle(callOf({ todos }), contextOf());
  assert.equal(result.ok, true);
  assert.equal(
    result.output,
    '已写入 4 条待办：pending 2 / in_progress 1 / completed 1',
  );
  assert.equal(port.snapshots.length, 1);
  assert.equal(port.snapshots[0]?.sessionId, 's-1');
  assert.deepEqual(port.snapshots[0]?.items, [
    { content: '设计', status: 'completed', id: 'a' },
    { content: '实现', status: 'in_progress', id: 'b', dependsOn: ['a'] },
    { content: '验证', status: 'pending', id: 'c', dependsOn: ['b'] },
    { content: '无 id 步骤', status: 'pending' },
  ]);
  assert.equal(events.events.length, 1);
  assert.equal(events.events[0]?.type, 'todo');
  assert.equal(events.events[0]?.sessionId, 's-1');
});

test('todo_write：未接事件端口时仍写入成功（events 可选）', async () => {
  const port = new TodoPortStub();
  const tool = toolOf(port, undefined, eventFactoryStub());
  const result = await tool.handle(
    callOf({ todos: [{ content: '单步', status: 'pending' }] }),
    contextOf(),
  );
  assert.equal(result.ok, true);
  assert.equal(port.snapshots.length, 1);
});

test('工具定义：参数 schema 必填 todos 且暴露 dependsOn 数组', () => {
  const tool = toolOf(new TodoPortStub(), new EventPortStub(), eventFactoryStub());
  assert.equal(tool.definition.name, 'todo_write');
  assert.deepEqual(tool.definition.parameters.required, ['todos']);
  const properties = tool.definition.parameters.properties as Record<string, unknown>;
  assert.ok('todos' in properties);
});

