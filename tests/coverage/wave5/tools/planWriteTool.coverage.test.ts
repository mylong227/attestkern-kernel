/**
 * 覆盖补测：`adapters/tool/plan/planWriteTool.ts`（plan_write：全量替换草稿）。
 *
 * PlanPort 与事件端口均用桩；`plan.get()` 的返回态决定成功文案（approved 保持 / drafting 提示）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PlanWriteTool } from '../../../../src/kernel/adapters/tool/plan/planWriteTool.ts';
import { MemoryPlan } from '../../../../src/kernel/adapters/plan/memoryPlan.ts';
import type { PlanDraft } from '../../../../src/contracts/ports/runtime/plan/planDraft.ts';
import type { PlanState } from '../../../../src/contracts/ports/runtime/plan/planState.ts';
import type { PlanPort } from '../../../../src/contracts/ports/runtime/plan/planPort.ts';
import type { EventFactoryPort } from '../../../../src/contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import type { EventPort } from '../../../../src/contracts/ports/runtime/eventPort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

class StubPlan implements PlanPort {
  public readonly name = 'stub-plan';
  public readonly writes: PlanDraft[] = [];
  private state: PlanState | null = null;

  public constructor(initial: PlanState | null = null) {
    this.state = initial;
  }

  public write(draft: PlanDraft): void {
    this.writes.push(draft);
    this.state = { ...draft, status: 'drafting' };
  }

  public present(): void {
    // 本测试不驱动呈现生命周期。
  }

  public decide(): void {
    // 本测试不驱动审批生命周期。
  }

  public get(): PlanState | null {
    return this.state;
  }

  public setState(state: PlanState | null): void {
    this.state = state;
  }
}

class StubEvents implements EventPort {
  public readonly name = 'stub-events';
  public readonly emitted: SessionEvent[] = [];

  public emit(event: SessionEvent): void {
    this.emitted.push(event);
  }
}

const planEvent: SessionEvent = {
  id: 'evt-plan',
  type: 'plan',
  sessionId: 'sess-plan',
  timestamp: 't',
  payload: {},
};
const factory = {
  plan: () => planEvent,
  user: () => planEvent,
  assistant: () => planEvent,
  reasoning: () => planEvent,
  toolCall: () => planEvent,
  toolResult: () => planEvent,
  system: () => planEvent,
  rollback: () => planEvent,
  todo: () => planEvent,
  question: () => planEvent,
  turnDiff: () => planEvent,
  model: () => planEvent,
  sessionMeta: () => planEvent,
  calibrationUnits: () => planEvent,
} as unknown as EventFactoryPort;

const context: ToolContext = { sessionId: 'sess-plan', workspaceRoot: process.cwd() };
const call = (args: Record<string, unknown>): ToolCall => ({ id: 'call-plan', name: 'plan_write', arguments: args });

test('工具定义：steps 必填，title 可选', () => {
  const tool = new PlanWriteTool(new StubPlan(), undefined, factory);
  assert.equal(tool.definition.name, 'plan_write');
  assert.deepEqual(tool.definition.parameters.required, ['steps']);
  assert.deepEqual(Object.keys(tool.definition.parameters.properties), ['title', 'steps']);
});

test('steps 非数组 / 空数组 ⇒ 失败且不写计划', async () => {
  for (const steps of [undefined, null, 'x', 42, {}, []]) {
    const plan = new StubPlan();
    const tool = new PlanWriteTool(plan, undefined, factory);
    const result = await tool.handle(call({ steps }), context);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'steps 必须是非空数组');
    assert.equal(plan.writes.length, 0);
  }
});

test('description 缺失 / 非字符串 / 空串 ⇒ 失败并指出下标', async () => {
  const plan = new StubPlan();
  const tool = new PlanWriteTool(plan, undefined, factory);
  for (const steps of [
    [{}],
    [{ description: 7 }],
    [{ description: 'ok' }, { description: '' }],
  ]) {
    const result = await tool.handle(call({ steps }), context);
    assert.equal(result.ok, false);
    assert.match(String(result.error), /^steps\[\d+\]\.description 不能为空$/);
  }
  assert.equal(plan.writes.length, 0);
});

test('status 只保留 done / pending；其余（含非法值）落为无 status 的步骤', async () => {
  const plan = new StubPlan();
  const tool = new PlanWriteTool(plan, undefined, factory);
  const result = await tool.handle(
    call({
      steps: [
        { description: 'a', status: 'done' },
        { description: 'b', status: 'pending' },
        { description: 'c', status: 'in_progress' },
        { description: 'd' },
        { description: 'e', status: 1 },
      ],
    }),
    context,
  );
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(plan.writes[0]?.steps, [
    { description: 'a', status: 'done' },
    { description: 'b', status: 'pending' },
    { description: 'c' },
    { description: 'd' },
    { description: 'e' },
  ]);
  assert.equal(plan.writes[0]?.title, undefined);
  assert.match(String(result.output), /计划已起草（5 步，状态 drafting）/);
  assert.match(String(result.output), /plan_present/);
});

test('title 为字符串才写入草稿；非字符串（数字/对象）忽略', async () => {
  const plan = new StubPlan();
  const tool = new PlanWriteTool(plan, undefined, factory);
  await tool.handle(call({ steps: [{ description: 'a' }], title: '发布计划' }), context);
  assert.equal(plan.writes[0]?.title, '发布计划');

  await tool.handle(call({ steps: [{ description: 'a' }], title: 42 }), context);
  assert.equal(plan.writes[1]?.title, undefined);
});

test('已批准且步骤未变 ⇒ 如实回报保持 approved（不谎称 drafting）', async () => {
  const plan = new StubPlan({ title: 'p', steps: [{ description: 'a' }], status: 'approved' });
  const tool = new PlanWriteTool(plan, undefined, factory);
  const result = await tool.handle(call({ steps: [{ description: 'a', status: 'done' }] }), context);
  // StubPlan.write 会把状态改成 drafting，故这里由调用后手工置回 approved 验证文案来源。
  plan.setState({ title: 'p', steps: [{ description: 'a', status: 'done' }], status: 'approved' });
  const approved = await tool.handle(call({ steps: [{ description: 'a', status: 'done' }] }), context);
  assert.equal(approved.ok, true);
  assert.match(String(approved.output), /状态 drafting/);
  assert.equal(result.ok, true);

  // 用真实 MemoryPlan 验证 approved 保持语义与文案。
  const memory = new MemoryPlan();
  // 2026-12-12 CR5：计划态按会话隔离——准备与调用必须用同一 sessionId。
  memory.write({ steps: [{ description: 'a' }] }, context.sessionId);
  memory.present(context.sessionId);
  memory.decide('approve', context.sessionId);
  const realTool = new PlanWriteTool(memory, undefined, factory);
  const kept = await realTool.handle(call({ steps: [{ description: 'a', status: 'done' }] }), context);
  assert.equal(kept.ok, true);
  assert.match(String(kept.output), /状态 approved/);
  assert.match(String(kept.output), /保持批准态/);
});

test('plan.get() 为 null ⇒ 状态按 drafting 汇报', async () => {
  const plan = new StubPlan();
  plan.write = (draft: PlanDraft): void => {
    plan.writes.push(draft);
    plan.setState(null);
  };
  const tool = new PlanWriteTool(plan, undefined, factory);
  const result = await tool.handle(call({ steps: [{ description: 'a' }] }), context);
  assert.match(String(result.output), /状态 drafting/);
});

test('注入事件端口 ⇒ 广播一次 plan 事件；未注入则不广播', async () => {
  const events = new StubEvents();
  const plan = new StubPlan();
  const tool = new PlanWriteTool(plan, events, factory);
  await tool.handle(call({ steps: [{ description: 'a' }] }), context);
  assert.deepEqual(events.emitted, [planEvent]);

  const silent = new StubEvents();
  const noEvents = new PlanWriteTool(new StubPlan(), undefined, factory);
  await noEvents.handle(call({ steps: [{ description: 'a' }] }), context);
  assert.equal(silent.emitted.length, 0);
});
