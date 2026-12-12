/**
 * 覆盖率补测：`AgUiEventMapper` 全事件分类映射与 run 生命周期事件。
 *
 * 断言口径：会话事件 → AG-UI 事件的**逐类映射**；不可映射事件为空数组；run 收尾带
 * 最后正文与步数；状态走快照/增量两段式。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { EventType } from '../../../../src/contracts/ports/runtime/event/eventType.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { AgUiEventMapper } from '../../../../src/protocols/agui/aguiEventMapper.ts';
import type { AgUiCustomEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiCustomEvent.ts';
import type { AgUiRunErrorEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiRunErrorEvent.ts';
import type { AgUiRunFinishedEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiRunFinishedEvent.ts';
import type { AgUiRunStartedEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiRunStartedEvent.ts';
import type { AgUiStateSnapshotEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiStateSnapshotEvent.ts';
import type { AgUiStepFinishedEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiStepFinishedEvent.ts';
import type { AgUiStepStartedEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiStepStartedEvent.ts';
import type { AgUiToolCallResultEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiToolCallResultEvent.ts';

/** 造一条会话事件。 */
const event = (type: EventType, payload: unknown, id = 'evt-1'): SessionEvent => ({
  id,
  type,
  sessionId: 'sess-cov-c',
  timestamp: '2026-01-01T00:00:00.000Z',
  payload,
});

/** 新建映射器。 */
const mapper = (): AgUiEventMapper =>
  new AgUiEventMapper({ threadId: 'thread-1', runId: 'run-1' });

describe('run 生命周期', () => {
  test('runStarted：带/不带 input', () => {
    const started = mapper().runStarted({ messages: [] }) as AgUiRunStartedEvent;
    assert.equal(started.type, 'RUN_STARTED');
    assert.equal(started.threadId, 'thread-1');
    assert.equal(started.runId, 'run-1');
    assert.deepEqual(started.input, { messages: [] });
    const bare = mapper().runStarted() as AgUiRunStartedEvent;
    assert.equal('input' in bare, false);
  });

  test('runFinished：finalText 取最近正文，steps 统计助手消息与工具调用', () => {
    const instance = mapper();
    instance.map(event('assistant', { content: 'first' }));
    instance.map(event('assistant', { content: 'second' }));
    instance.map(event('tool_call', { callId: 'c1', name: 'shell', args: {} }));
    const finished = instance.runFinished() as AgUiRunFinishedEvent;
    assert.equal(finished.type, 'RUN_FINISHED');
    assert.deepEqual(finished.result, { finalText: 'second', steps: 3 });
  });

  test('runError：可带 code（取消）', () => {
    const plain = mapper().runError('boom') as AgUiRunErrorEvent;
    assert.equal(plain.type, 'RUN_ERROR');
    assert.equal(plain.message, 'boom');
    assert.equal('code' in plain, false);
    const cancelled = mapper().runError('cancelled', 'CANCELLED') as AgUiRunErrorEvent;
    assert.equal(cancelled.code, 'CANCELLED');
  });

  test('step：started/finished 成对，缺省 stepName=run', () => {
    const started = mapper().step('started') as AgUiStepStartedEvent;
    assert.equal(started.type, 'STEP_STARTED');
    assert.equal(started.stepName, 'run');
    const finished = mapper().step('finished', 'custom') as AgUiStepFinishedEvent;
    assert.equal(finished.type, 'STEP_FINISHED');
    assert.equal(finished.stepName, 'custom');
  });

  test('initialState：空对象不发，非空发首个 STATE_SNAPSHOT', () => {
    const instance = mapper();
    assert.deepEqual(instance.initialState({}), []);
    const events = instance.initialState({ todos: [] });
    const snapshot = events[0] as AgUiStateSnapshotEvent;
    assert.equal(snapshot.type, 'STATE_SNAPSHOT');
    assert.deepEqual(snapshot.snapshot, { todos: [] });
  });
});

describe('会话事件映射', () => {
  test('assistant：正文 + 思考链各成三元组', () => {
    const events = mapper().map(event('assistant', { content: 'answer', reasoning: 'think' }));
    assert.deepEqual(
      events.map((entry) => entry.type),
      [
        'REASONING_MESSAGE_START',
        'REASONING_MESSAGE_CONTENT',
        'REASONING_MESSAGE_END',
        'TEXT_MESSAGE_START',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_END',
      ],
    );
    assert.equal((events[1] as { delta: string }).delta, 'think');
    assert.equal((events[4] as { delta: string }).delta, 'answer');
    assert.equal((events[0] as { messageId: string }).messageId, 'evt-1-thought');
    assert.equal((events[3] as { messageId: string }).messageId, 'evt-1');
  });

  test('assistant：只有正文 / 只有思考 / 两者皆空', () => {
    assert.deepEqual(
      mapper()
        .map(event('assistant', { content: 'only' }))
        .map((entry) => entry.type),
      ['TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END'],
    );
    assert.deepEqual(
      mapper()
        .map(event('assistant', { reasoning: 'only' }))
        .map((entry) => entry.type),
      ['REASONING_MESSAGE_START', 'REASONING_MESSAGE_CONTENT', 'REASONING_MESSAGE_END'],
    );
    assert.deepEqual(mapper().map(event('assistant', {})), []);
  });

  test('reasoning：非空产三元组，空不产', () => {
    assert.equal(mapper().map(event('reasoning', { content: 'r' })).length, 3);
    assert.deepEqual(mapper().map(event('reasoning', { content: '' })), []);
  });

  test('tool_call：START / ARGS / END', () => {
    const events = mapper().map(
      event('tool_call', { callId: 'c1', name: 'shell', args: { command: 'ls' } }),
    );
    assert.deepEqual(
      events.map((entry) => entry.type),
      ['TOOL_CALL_START', 'TOOL_CALL_ARGS', 'TOOL_CALL_END'],
    );
    assert.equal((events[0] as { toolCallName: string }).toolCallName, 'shell');
    assert.equal((events[1] as { delta: string }).delta, '{"command":"ls"}');
  });

  test('tool_call：缺 callId 丢弃；args 缺省/循环引用回落 {}', () => {
    assert.deepEqual(mapper().map(event('tool_call', { name: 'shell' })), []);
    const missingArgs = mapper().map(event('tool_call', { callId: 'c1', name: 'shell' }));
    assert.equal((missingArgs[1] as { delta: string }).delta, '{}');
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const circularArgs = mapper().map(
      event('tool_call', { callId: 'c2', name: 'shell', args: circular }),
    );
    assert.equal((circularArgs[1] as { delta: string }).delta, '{}');
  });

  test('tool_result：成功有输出 / 成功无输出 / 失败有错误 / 失败无错误', () => {
    const ok = mapper().map(
      event('tool_result', { callId: 'c1', ok: true, output: 'done' }),
    ) as AgUiToolCallResultEvent[];
    assert.equal(ok[0]?.type, 'TOOL_CALL_RESULT');
    assert.equal(ok[0]?.content, 'done');
    assert.equal(ok[0]?.messageId, 'tool-c1');
    assert.equal(ok[0]?.role, 'tool');

    const empty = mapper().map(event('tool_result', { callId: 'c2', ok: true }));
    assert.equal((empty[0] as AgUiToolCallResultEvent).content, '(无输出)');

    const failed = mapper().map(
      event('tool_result', { callId: 'c3', ok: false, error: 'boom' }),
    );
    assert.equal((failed[0] as AgUiToolCallResultEvent).content, 'boom');

    const failedEmpty = mapper().map(event('tool_result', { callId: 'c4', ok: false }));
    assert.equal((failedEmpty[0] as AgUiToolCallResultEvent).content, '工具执行失败');
    assert.deepEqual(mapper().map(event('tool_result', { ok: true })), []);
  });

  test('todo / plan → 状态快照与增量', () => {
    const instance = mapper();
    const todos = instance.map(event('todo', { todos: [{ content: 'a', status: 'pending' }] }));
    assert.equal(todos[0]?.type, 'STATE_SNAPSHOT');
    const plan = instance.map(event('plan', { title: 'P', steps: [] }));
    assert.equal(plan[0]?.type, 'STATE_DELTA');
  });

  test('question / turn_diff / model → CUSTOM', () => {
    const question = mapper().map(event('question', { questions: [] }));
    assert.equal(question[0]?.type, 'CUSTOM');
    assert.equal((question[0] as AgUiCustomEvent).name, 'question');
    const diff = mapper().map(event('turn_diff', { files: [] }));
    assert.equal((diff[0] as AgUiCustomEvent).name, 'turn_diff');
    const usage = mapper().map(event('model', { usage: { totalTokens: 3 } }));
    assert.equal((usage[0] as AgUiCustomEvent).name, 'usage');
    assert.deepEqual((usage[0] as AgUiCustomEvent).value, { totalTokens: 3 });
  });

  test('system：只转发【】前缀；其它类型不映射', () => {
    const forwarded = mapper().map(event('system', { content: '【预算】停' }));
    assert.equal((forwarded[0] as AgUiCustomEvent).name, 'system');
    assert.deepEqual(mapper().map(event('system', { content: '内部提示' })), []);
    assert.deepEqual(mapper().map(event('audit', { record: {} })), []);
    assert.deepEqual(mapper().map(event('rollback', { ok: true })), []);
  });

  test('R1 D8：turn_interrupted 写入状态树 interrupted 键 + CUSTOM；turn_resumed 清除', () => {
    const instance = mapper();
    const interrupted = instance.map(event('turn_interrupted', { requestId: 'c1', resumeToken: 'tok' }));
    const custom = interrupted.find((e) => e.type === 'CUSTOM') as AgUiCustomEvent | undefined;
    assert.equal(custom?.name, 'turn_interrupted');
    // 状态树已带 interrupted（STATE_SNAPSHOT 首段或 STATE_DELTA）
    const stateEvent = interrupted.find((e) => e.type === 'STATE_SNAPSHOT' || e.type === 'STATE_DELTA');
    assert.ok(stateEvent !== undefined, '挂起必须同时更新状态树');

    const resumed = instance.map(event('turn_resumed', { requestId: 'c1', action: 'approve' }));
    assert.equal((resumed.find((e) => e.type === 'CUSTOM') as AgUiCustomEvent | undefined)?.name, 'turn_resumed');
    // 恢复后状态键被删除（emit delete delta 或快照不再含 interrupted）
    const clearEvent = resumed.find((e) => e.type === 'STATE_DELTA' || e.type === 'STATE_SNAPSHOT');
    assert.ok(clearEvent !== undefined, '恢复必须清除状态树挂起键');
  });

  test('CR5：turn_interrupted 的 resumeToken 是协议控制字段（不得被打码），凭据仍打码', () => {
    const instance = mapper();
    const payload = {
      reason: 'approval timeout',
      pendingRequests: [
        { requestId: 'c1', resumeToken: 'tok-abc', authorization: 'Bearer sk-live-should-hide' },
      ],
    };
    const events = instance.map(event('turn_interrupted', payload));
    const custom = events.find((e) => e.type === 'CUSTOM') as AgUiCustomEvent | undefined;
    const value = custom?.value as { readonly pendingRequests?: readonly Record<string, unknown>[] } | undefined;
    assert.equal(value?.pendingRequests?.[0]?.['resumeToken'], 'tok-abc', '前端必须拿到原令牌才能恢复');
    assert.notEqual(
      value?.pendingRequests?.[0]?.['authorization'],
      'Bearer sk-live-should-hide',
      '凭据键仍必须打码',
    );

    // 旧形态：resumeToken 直接在 payload 顶层。
    const legacy = instance.map(event('turn_interrupted', { requestId: 'c2', resumeToken: 'tok-top' }));
    const legacyCustom = legacy.find((e) => e.type === 'CUSTOM') as AgUiCustomEvent | undefined;
    assert.equal((legacyCustom?.value as { readonly resumeToken?: string }).resumeToken, 'tok-top');
  });

  test('负载非对象（null / 原始值）→ 各分支安全回落', () => {
    assert.deepEqual(mapper().map(event('assistant', null)), []);
    assert.deepEqual(mapper().map(event('tool_call', 'raw')), []);
    assert.deepEqual(mapper().map(event('system', null)), []);
  });
});

describe('显式入口', () => {
  test('activities 委托给活动映射器', () => {
    const instance = mapper();
    const events = instance.activities(
      event('tool_call', { callId: 'c1', name: 'shell', args: {} }),
    );
    assert.equal(events[0]?.type, 'ACTIVITY_SNAPSHOT');
    assert.deepEqual(instance.activities(event('assistant', { content: 'x' })), []);
  });

  test('mapState：整份状态替换，无变化不发事件', () => {
    const instance = mapper();
    const snapshot = instance.mapState({ a: 1 });
    assert.equal(snapshot[0]?.type, 'STATE_SNAPSHOT');
    assert.deepEqual(instance.mapState({ a: 1 }), []);
    const delta = instance.mapState({ a: 2 });
    assert.equal(delta[0]?.type, 'STATE_DELTA');
  });

  test('messagesSnapshot：缺省/空不发送，非空发快照', () => {
    assert.deepEqual(mapper().messagesSnapshot(), []);
    assert.deepEqual(mapper().messagesSnapshot([]), []);
    const events = mapper().messagesSnapshot([{ id: 'm1' }]);
    assert.equal(events[0]?.type, 'MESSAGES_SNAPSHOT');
    assert.deepEqual((events[0] as { messages: readonly unknown[] }).messages, [{ id: 'm1' }]);
  });
});
