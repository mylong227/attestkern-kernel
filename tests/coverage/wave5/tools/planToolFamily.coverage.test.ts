/**
 * 覆盖补测：计划 / 待办 / 提问工具族（plan_read、todo_read、plan_present、ask_user、spill_read）。
 *
 * 计划端口、待办端口、用户回答端口、事件端口全部为桩：不进入真实交互，也不落盘。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PlanReadTool } from '../../../../src/kernel/adapters/tool/plan/planReadTool.ts';
import { TodoReadTool } from '../../../../src/kernel/adapters/tool/plan/todoReadTool.ts';
import { PlanPresentTool } from '../../../../src/kernel/adapters/tool/plan/planPresentTool.ts';
import { AskUserTool } from '../../../../src/kernel/adapters/tool/plan/askUserTool.ts';
import { SpillReadTool } from '../../../../src/kernel/adapters/tool/meta/spillReadTool.ts';
import type { PlanPort } from '../../../../src/contracts/ports/runtime/plan/planPort.ts';
import type { PlanState } from '../../../../src/contracts/ports/runtime/plan/planState.ts';
import type { TodoItem } from '../../../../src/contracts/ports/runtime/todo/todoItem.ts';
import type { TodoPort } from '../../../../src/contracts/ports/runtime/todo/todoPort.ts';
import type { AskAnswer } from '../../../../src/contracts/ports/runtime/userResponder/askAnswer.ts';
import type { AskQuestion } from '../../../../src/contracts/ports/runtime/userResponder/askQuestion.ts';
import type { UserResponder } from '../../../../src/contracts/ports/runtime/userResponder/userResponder.ts';
import type { EventFactoryPort } from '../../../../src/contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import type { EventPort } from '../../../../src/contracts/ports/runtime/eventPort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { SpillPort } from '../../../../src/contracts/ports/memory/spill/spillPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

class PlanSpy implements PlanPort {
  public readonly name = 'spy-plan';
  public status: PlanState['status'] = 'drafting';
  public readonly calls: string[] = [];
  private state: PlanState | null;

  public constructor(state: PlanState | null) {
    this.state = state;
  }

  public get(): PlanState | null {
    return this.state;
  }

  public write(): void {
    this.calls.push('write');
  }

  public present(): void {
    this.calls.push('present');
    if (this.state !== null) this.state = { ...this.state, status: 'presented' };
  }

  public decide(decision: 'approve' | 'reject'): void {
    this.calls.push(`decide:${decision}`);
    if (this.state !== null) this.state = { ...this.state, status: decision === 'approve' ? 'approved' : 'rejected' };
  }
}

class QueueResponder implements UserResponder {
  public readonly name = 'queue';
  public readonly asked: (readonly AskQuestion[])[] = [];
  private readonly answers: (readonly AskAnswer[])[];

  public constructor(answers: (readonly AskAnswer[])[]) {
    this.answers = [...answers];
  }

  public ask(questions: readonly AskQuestion[]): Promise<readonly AskAnswer[]> {
    this.asked.push(questions);
    return Promise.resolve(this.answers.shift() ?? []);
  }
}

class StubEvents implements EventPort {
  public readonly name = 'stub-events';
  public readonly emitted: SessionEvent[] = [];

  public emit(event: SessionEvent): void {
    this.emitted.push(event);
  }
}

const event: SessionEvent = {
  id: 'evt',
  type: 'plan',
  sessionId: 'sess',
  timestamp: 't',
  payload: {},
};
const factory = {
  plan: () => event,
  question: () => event,
  user: () => event,
  assistant: () => event,
  reasoning: () => event,
  toolCall: () => event,
  toolResult: () => event,
  system: () => event,
  rollback: () => event,
  todo: () => event,
  turnDiff: () => event,
  model: () => event,
  sessionMeta: () => event,
  calibrationUnits: () => event,
} as unknown as EventFactoryPort;

const context: ToolContext = { sessionId: 'sess-plan', workspaceRoot: process.cwd() };
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: 'call-plan', name, arguments: args });

test('plan_read：无计划给提示；有计划返回状态 JSON', async () => {
  const empty = new PlanReadTool(new PlanSpy(null));
  assert.equal(empty.definition.name, 'plan_read');
  assert.equal((await empty.handle(call('plan_read'), context)).output, '(尚无计划)');

  const state: PlanState = { title: 't', steps: [{ description: 'a' }], status: 'presented' };
  const tool = new PlanReadTool(new PlanSpy(state));
  const result = await tool.handle(call('plan_read'), context);
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(String(result.output)), state);
});

test('todo_read：按会话列出待办并序列化（空表也是合法快照）', async () => {
  class StubTodo implements TodoPort {
    public readonly name = 'stub-todo';
    public readonly seen: string[] = [];
    public list(sessionId: string): readonly TodoItem[] {
      this.seen.push(sessionId);
      return [{ content: 'a', status: 'pending' }, { content: 'b', status: 'completed' }];
    }
    public snapshot(): void {
      // 本测试不写待办。
    }
  }
  const todo = new StubTodo();
  const tool = new TodoReadTool(todo);
  assert.equal(tool.definition.name, 'todo_read');
  const result = await tool.handle(call('todo_read'), context);
  assert.deepEqual(todo.seen, ['sess-plan']);
  assert.deepEqual(JSON.parse(String(result.output)), [
    { content: 'a', status: 'pending' },
    { content: 'b', status: 'completed' },
  ]);
});

test('plan_present：无计划 ⇒ 失败且不提问', async () => {
  const responder = new QueueResponder([]);
  const tool = new PlanPresentTool(new PlanSpy(null), responder, undefined, factory);
  const result = await tool.handle(call('plan_present'), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /还没有计划|noPlan|计划/i);
  assert.equal(responder.asked.length, 0);
});

test('plan_present：approve ⇒ 呈现 + 批准 + 两次 plan 事件', async () => {
  const plan = new PlanSpy({ steps: [{ description: 'a' }], status: 'drafting' });
  const responder = new QueueResponder([[{ id: 'plan_decision', selected: ['approve'] }]]);
  const events = new StubEvents();
  const tool = new PlanPresentTool(plan, responder, events, factory);
  const result = await tool.handle(call('plan_present'), {
    ...context,
    signal: new AbortController().signal,
  });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(plan.calls, ['present', 'decide:approve']);
  assert.deepEqual(events.emitted.length, 2);
  assert.equal(responder.asked.length, 1);
  assert.equal(responder.asked[0]?.[0]?.id, 'plan_decision');
  assert.match(String(result.output), /批准/);
});

test('plan_present：reject ⇒ 驳回并给出重新规划提示', async () => {
  const plan = new PlanSpy({ steps: [], status: 'drafting' });
  const responder = new QueueResponder([[{ id: 'plan_decision', selected: ['reject'] }]]);
  const tool = new PlanPresentTool(plan, responder, undefined, factory);
  const result = await tool.handle(call('plan_present'), context);
  assert.equal(result.ok, true);
  assert.deepEqual(plan.calls, ['present', 'decide:reject']);
  assert.match(String(result.output), /驳回|重新规划/);
});

test('plan_present：无人值守（空 selected）⇒ 不改计划状态，如实说明拿不到审批', async () => {
  const plan = new PlanSpy({ steps: [], status: 'drafting' });
  const responder = new QueueResponder([[{ id: 'plan_decision', selected: [] }]]);
  const events = new StubEvents();
  const tool = new PlanPresentTool(plan, responder, events, factory);
  const result = await tool.handle(call('plan_present'), context);
  assert.equal(result.ok, false);
  assert.deepEqual(plan.calls, ['present'], '绝不把「无人回答」当成 reject');
  assert.equal(events.emitted.length, 1);
  assert.match(String(result.error), /无人|无法|审批/);
});

test('plan_present：回答缺失（空数组）⇒ 失败且不改状态', async () => {
  const plan = new PlanSpy({ steps: [], status: 'drafting' });
  const responder = new QueueResponder([[]]);
  const tool = new PlanPresentTool(plan, responder, undefined, factory);
  const result = await tool.handle(call('plan_present'), context);
  assert.equal(result.ok, false);
  assert.deepEqual(plan.calls, ['present']);
});

test('ask_user：questions 非数组 / 空数组 ⇒ 失败且不提问', async () => {
  const responder = new QueueResponder([]);
  const tool = new AskUserTool(responder, undefined, factory);
  for (const questions of [undefined, null, 'x', []]) {
    const result = await tool.handle(call('ask_user', { questions }), context);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'questions 必须是非空数组');
  }
  assert.equal(responder.asked.length, 0);
});

test('ask_user：字段归一（缺省 id/question、header/options/multi_select 可选）+ 事件 + 答案 JSON', async () => {
  const responder = new QueueResponder([[{ id: 'q0', selected: ['A'] }]]);
  const events = new StubEvents();
  const tool = new AskUserTool(responder, events, factory);
  assert.equal(tool.definition.name, 'ask_user');

  const result = await tool.handle(
    call('ask_user', {
      questions: [
        {},
        {
          id: 'q1',
          question: '选哪个？',
          header: '选择',
          multi_select: true,
          options: [{ label: 'A' }, { label: 'B', description: '说明 B' }, {}],
        },
        { id: 'q2', question: '自由输入', options: 'not-array' },
      ],
    }),
    { ...context, signal: new AbortController().signal },
  );
  assert.equal(result.ok, true, result.error);
  const asked = responder.asked[0] ?? [];
  assert.deepEqual(asked[0], { id: 'q0', question: '' });
  assert.deepEqual(asked[1], {
    id: 'q1',
    question: '选哪个？',
    header: '选择',
    options: [{ label: 'A' }, { label: 'B', description: '说明 B' }, { label: '' }],
    multiSelect: true,
  });
  assert.deepEqual(asked[2], { id: 'q2', question: '自由输入' });
  assert.equal(events.emitted.length, 1);
  assert.deepEqual(JSON.parse(String(result.output)), { answers: [{ id: 'q0', selected: ['A'] }] });
});

test('ask_user：无事件端口时仍返回答案（事件是可选项）', async () => {
  const responder = new QueueResponder([[{ id: 'q0', selected: [] }]]);
  const tool = new AskUserTool(responder, undefined, factory);
  const result = await tool.handle(call('ask_user', { questions: [{}] }), context);
  assert.equal(result.ok, true);
});

test('spill_read：命中返回完整文本；未知 id 明确失败', async () => {
  class StubSpill implements SpillPort {
    public readonly name = 'stub-spill';
    public spill(): Promise<never> {
      return Promise.reject(new Error('not used'));
    }
    public read(id: string): Promise<string | undefined> {
      return Promise.resolve(id === 'spill_ok' ? '完整外溢文本' : undefined);
    }
    public collect(): Promise<number> {
      return Promise.resolve(0);
    }
  }
  const tool = new SpillReadTool(new StubSpill());
  assert.equal(tool.definition.name, 'spill_read');
  assert.deepEqual(tool.definition.parameters.required, ['id']);
  const hit = await tool.handle(call('spill_read', { id: 'spill_ok' }), context);
  assert.deepEqual(hit, { callId: 'call-plan', ok: true, output: '完整外溢文本' });
  const miss = await tool.handle(call('spill_read', { id: 'missing' }), context);
  assert.equal(miss.ok, false);
  assert.equal(miss.error, '外溢内容不存在: missing');

  const noId = await tool.handle(call('spill_read', {}), context);
  assert.equal(noId.ok, false);
  assert.equal(noId.error, '外溢内容不存在: ');
});
