/**
 * 覆盖补测：`adapters/tool/workflow/runPlanTool.ts`（todo DAG → 工作流）。
 *
 * `WorkflowRunner` 换成模块级桩（不真跑子代理）：覆盖待办筛选、无 id 自动串行、
 * dependsOn 透传、结果回写（done/skipped → completed）、事件广播、成功/失败渲染、
 * 环/规格错误与通用异常的错误映射、端口缺省（events 未注入）。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import type { WorkflowDef } from '../../../../src/contracts/ports/autonomy/workflowDef.ts';
import type { WorkflowResult } from '../../../../src/kernel/autonomy/workflowTypes/workflowResult.ts';
import type { EventFactoryPort } from '../../../../src/contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { TodoItem } from '../../../../src/contracts/ports/runtime/todo/todoItem.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

interface RunInvocation {
  readonly def: WorkflowDef;
  readonly options: {
    readonly maxConcurrency?: number;
    readonly signal?: AbortSignal | undefined;
    readonly persist?: boolean;
  };
}

const runner = vi.hoisted(() => ({
  invocations: [] as RunInvocation[],
  outcome: undefined as unknown,
  calls: 0,
}));

vi.mock('../../../../src/kernel/autonomy/workflowRunner.ts', () => {
  class WorkflowCycleError extends Error {}
  class WorkflowSpecError extends Error {}
  class WorkflowRunner {
    public constructor(_ports: unknown, private readonly options: RunInvocation['options']) {}

    public async run(def: WorkflowDef): Promise<WorkflowResult> {
      runner.calls += 1;
      runner.invocations.push({ def, options: this.options });
      const outcome = runner.outcome;
      if (outcome instanceof Error) throw outcome;
      return outcome as WorkflowResult;
    }
  }
  return {
    WorkflowRunner,
    DEFAULT_WORKFLOW_CONCURRENCY: 4,
    WorkflowCycleError,
    WorkflowSpecError,
  };
});

const { RunPlanTool } = await import(
  '../../../../src/kernel/autonomy/tools/workflow/runPlanTool.ts'
);
const { WorkflowCycleError, WorkflowSpecError } = await import(
  '../../../../src/kernel/autonomy/workflowRunner.ts'
);

class StubTodo {
  public readonly name = 'stub-todo';
  public readonly snapshots: { readonly items: readonly TodoItem[]; readonly sessionId: string | undefined }[] = [];
  private items: readonly TodoItem[];

  public constructor(items: readonly TodoItem[]) {
    this.items = items;
  }

  public list(): readonly TodoItem[] {
    return this.items;
  }

  public snapshot(items: readonly TodoItem[], sessionId?: string): void {
    this.items = items;
    this.snapshots.push({ items, sessionId });
  }
}

class StubEvents {
  public readonly name = 'stub-events';
  public readonly emitted: SessionEvent[] = [];

  public emit(event: SessionEvent): void {
    this.emitted.push(event);
  }
}

const factory: EventFactoryPort = {
  turnInterrupted: (sessionId) => ({ id: 'evt-int', type: 'turn_interrupted', sessionId, payload: {}, timestamp: 't' }) as SessionEvent,
  turnResumed: (sessionId) => ({ id: 'evt-res', type: 'turn_resumed', sessionId, payload: {}, timestamp: 't' }) as SessionEvent,
  todo: (sessionId, todos) =>
    ({ id: 'evt-todo', type: 'todo', sessionId, payload: todos, timestamp: 't' }) as SessionEvent,
  user: () => ({}) as SessionEvent,
  assistant: () => ({}) as SessionEvent,
  reasoning: () => ({}) as SessionEvent,
  toolCall: () => ({}) as SessionEvent,
  toolResult: () => ({}) as SessionEvent,
  system: () => ({}) as SessionEvent,
  rollback: () => ({}) as SessionEvent,
  plan: () => ({}) as SessionEvent,
  question: () => ({}) as SessionEvent,
  turnDiff: () => ({}) as SessionEvent,
  model: () => ({}) as SessionEvent,
  sessionMeta: () => ({}) as SessionEvent,
  calibrationUnits: () => ({}) as SessionEvent,
};

const context: ToolContext = { sessionId: 'sess-plan', workspaceRoot: process.cwd() };

const call = (args: Record<string, unknown> = {}): ToolCall => ({
  id: 'call-plan',
  name: 'run_plan',
  arguments: args,
});

const reset = (outcome: WorkflowResult | Error): void => {
  runner.invocations = [];
  runner.calls = 0;
  runner.outcome = outcome;
};

const workflowResult = (
  steps: WorkflowResult['steps'],
  ok = true,
): WorkflowResult => ({
  ok,
  steps,
  blackboard: {},
  runId: 'run-1',
  resumed: [],
});

test('空计划（全部已完成）⇒ 不构造工作流，直接失败', async () => {
  reset(workflowResult([]));
  const todo = new StubTodo([
    { content: 'done-1', status: 'completed' },
    { content: 'done-2', status: 'completed', id: 'd2' },
  ]);
  const tool = new RunPlanTool({} as never, todo, undefined, factory);
  const result = await tool.handle(call(), context);
  assert.equal(result.ok, false);
  assert.equal(result.error, '当前没有未完成的 todo 步骤');
  assert.equal(runner.calls, 0);
});

test('buildSteps：无 id 按顺序自动串行；有 id/依赖原样透传；运行名取自参数', async () => {
  reset(workflowResult([]));
  const todo = new StubTodo([
    { content: 'step zero', status: 'completed' },
    { content: 'step one', status: 'pending' },
    { content: 'step two', status: 'pending' },
    { content: 'with id', status: 'in_progress', id: 'x' },
    { content: 'with deps', status: 'pending', id: 'y', dependsOn: ['x'] },
  ]);
  const tool = new RunPlanTool({} as never, todo, undefined, factory);
  const result = await tool.handle(call({ name: 'my-plan' }), context);
  assert.equal(result.ok, true, result.error);
  const invocation = runner.invocations[0];
  assert.ok(invocation !== undefined);
  assert.equal(invocation.def.name, 'my-plan');
  assert.deepEqual(invocation.def.steps, [
    { id: 'auto_2', prompt: 'step one' },
    { id: 'auto_3', prompt: 'step two', dependsOn: ['auto_2'] },
    { id: 'x', prompt: 'with id' },
    { id: 'y', prompt: 'with deps', dependsOn: ['x'] },
  ]);
});

test('运行参数：并发上限 / persist / 会话取消信号透传', async () => {
  reset(workflowResult([]));
  const controller = new AbortController();
  const tool = new RunPlanTool(
    {} as never,
    new StubTodo([{ content: 'one', status: 'pending' }]),
    undefined,
    factory,
  );
  await tool.handle(call(), { ...context, signal: controller.signal });
  const invocation = runner.invocations[0];
  assert.equal(invocation?.options.maxConcurrency, 4);
  assert.equal(invocation?.options.persist, true);
  assert.equal(invocation?.options.signal, controller.signal);
});

test('结果回写：done/skipped → completed；failed/running 保持原状；快照 + 事件各一次', async () => {
  reset(
    workflowResult([
      { id: 'auto_1', ok: true, status: 'done', steps: 1, durationMs: 5, output: 'a' },
      { id: 'auto_2', ok: true, status: 'skipped', steps: 0, durationMs: 0 },
      { id: 'auto_3', ok: false, status: 'failed', error: 'boom', steps: 2, durationMs: 9 },
    ]),
  );
  const todo = new StubTodo([
    { content: 'one', status: 'pending' },
    { content: 'two', status: 'pending' },
    { content: 'three', status: 'pending' },
    { content: 'already done', status: 'completed' },
  ]);
  const events = new StubEvents();
  const tool = new RunPlanTool({} as never, todo, events, factory);
  const result = await tool.handle(call(), context);
  assert.equal(result.ok, true, result.error);

  assert.equal(todo.snapshots.length, 1);
  assert.deepEqual(
    todo.snapshots[0]?.items.map((item) => item.status),
    ['completed', 'completed', 'pending', 'completed'],
  );
  assert.equal(todo.snapshots[0]?.sessionId, 'sess-plan');
  assert.equal(events.emitted.length, 1);
  assert.equal(events.emitted[0]?.type, 'todo');

  assert.equal(
    result.output,
    [
      'runId=run-1',
      '计划执行完成',
      '- [done] auto_1 (5ms)',
      '- [skipped] auto_2 (0ms)',
      '- [failed] auto_3 (9ms)：boom',
    ].join('\n'),
  );
});

test('结果回写：done 但 ok:false（截断/验证失败）不得标 completed，渲染要标未完成（2026-12-12 CR4）', async () => {
  reset(
    workflowResult(
      [
        {
          id: 'auto_1',
          ok: false,
          status: 'done',
          steps: 3,
          durationMs: 7,
          output: '半截产出',
          truncated: true,
        },
      ],
      false,
    ),
  );
  const todo = new StubTodo([{ content: 'one', status: 'pending' }]);
  const tool = new RunPlanTool({} as never, todo, new StubEvents(), factory);
  const result = await tool.handle(call(), context);
  assert.equal(todo.snapshots[0]?.items[0]?.status, 'pending', '没做完的步骤必须保持 pending（下次重跑）');
  // 整体 ok:false 时渲染文本落在 error（与既有用例同口径）。
  const rendered = result.error ?? result.output ?? '';
  assert.match(rendered, /- \[done\] auto_1 \(7ms\)/u);
  assert.match(rendered, /⚠️ 达步数上限/u, '未完成必须带本步自己的短标签');
  assert.doesNotMatch(rendered, /⚠️ ⚠️/u, '标记不得双写');
  assert.doesNotMatch(rendered, /前序步骤/u, '不得复用给下游注入写的「前序步骤」文案');
});

test('计划步骤中止、验收失败、尚未验证和未知原因分别标明，待办保留', async () => {
  for (const [details, label] of [
    [{ aborted: true }, '被熔断/取消'],
    [{ verificationState: 'failed' }, '验证失败'],
    [{ verificationState: 'unverified' }, '未验证'],
    [{}, '未完成'],
  ] as const) {
    reset(workflowResult([{ id: 'auto_1', ok: false, status: 'done', steps: 1, durationMs: 1, ...details }], false));
    const todo = new StubTodo([{ content: 'one', status: 'pending' }]);
    const tool = new RunPlanTool({} as never, todo, new StubEvents(), factory);
    const result = await tool.handle(call(), context);
    assert.ok(result.error?.includes(`⚠️ ${label}`));
    assert.equal(todo.snapshots[0]?.items[0]?.status, 'pending');
  }
});

test('CR5：指向已完成项的 dependsOn 被剔除（否则依赖不存在 ⇒ 计划永久跑不动）', async () => {
  reset(workflowResult([{ id: 'b', ok: true, status: 'done', steps: 1, durationMs: 3 }]));
  const todo = new StubTodo([
    { content: 'a', status: 'completed', id: 'a' },
    { content: 'b', status: 'pending', id: 'b', dependsOn: ['a'] },
  ]);
  const tool = new RunPlanTool({} as never, todo, new StubEvents(), factory);
  const result = await tool.handle(call(), context);
  assert.equal(result.ok, true, result.error);
  const def = runner.invocations[0]?.def;
  assert.deepEqual(
    def?.steps.map((step) => ({ id: step.id, dependsOn: step.dependsOn })),
    [{ id: 'b', dependsOn: undefined }],
    '已完成的依赖必须从本次 DAG 中剔除',
  );
});

test('整体失败 ⇒ ok:false 且 error 为同一份渲染文本（保留逐步状态）', async () => {
  reset(
    workflowResult(
      [
        { id: 'auto_1', ok: false, status: 'failed', error: '测试红', steps: 1, durationMs: 2 },
        { id: 'auto_2', ok: false, status: 'blocked', error: '上游失败', steps: 0, durationMs: 0 },
      ],
      false,
    ),
  );
  const tool = new RunPlanTool(
    {} as never,
    new StubTodo([
      { content: 'one', status: 'pending' },
      { content: 'two', status: 'pending' },
    ]),
    undefined,
    factory,
  );
  const result = await tool.handle(call(), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /计划执行有失败/);
  assert.match(String(result.error), /\[blocked\] auto_2/);
});

test('events 未注入时仍回写 todo（事件是可选项）', async () => {
  reset(workflowResult([{ id: 'auto_1', ok: true, status: 'done', steps: 0, durationMs: 0 }]));
  const todo = new StubTodo([{ content: 'one', status: 'pending' }]);
  const tool = new RunPlanTool({} as never, todo, undefined, factory);
  await tool.handle(call(), context);
  assert.equal(todo.snapshots.length, 1);
});

test('WorkflowCycleError / WorkflowSpecError ⇒ 只回传错误文案', async () => {
  reset(new WorkflowCycleError('依赖成环'));
  const tool = new RunPlanTool(
    {} as never,
    new StubTodo([{ content: 'one', status: 'pending' }]),
    undefined,
    factory,
  );
  const cycle = await tool.handle(call(), context);
  assert.equal(cycle.ok, false);
  assert.equal(cycle.error, '依赖成环');

  reset(new WorkflowSpecError('规格非法'));
  const spec = await tool.handle(call(), context);
  assert.equal(spec.ok, false);
  assert.equal(spec.error, '规格非法');
});

test('其它异常 ⇒ ErrorMessage.of 归一为可读文本', async () => {
  reset(new Error('runner exploded'));
  const tool = new RunPlanTool(
    {} as never,
    new StubTodo([{ content: 'one', status: 'pending' }]),
    undefined,
    factory,
  );
  const result = await tool.handle(call(), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /runner exploded/);
});

test('工具定义：只暴露可选 name 参数', () => {
  const tool = new RunPlanTool(
    {} as never,
    new StubTodo([]),
    undefined,
    factory,
  );
  assert.deepEqual(tool.definition.parameters.required, []);
  assert.deepEqual(Object.keys(tool.definition.parameters.properties), ['name']);
  assert.match(tool.definition.description, /todo/);
});
