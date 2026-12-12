/**
 * 覆盖率补测：`AgUiActivityMapper`（工具/子代理活动 → ACTIVITY_*）。
 *
 * 断言口径：开始快照 + 结束增量成对；缺 callId / 无对应开始事件时**不伪造**事件。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { EventType } from '../../../../src/contracts/ports/runtime/event/eventType.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import { AgUiActivityMapper } from '../../../../src/protocols/agui/aguiActivityMapper.ts';
import type { AgUiActivityDeltaEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiActivityDeltaEvent.ts';
import type { AgUiActivitySnapshotEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiActivitySnapshotEvent.ts';

/** 造一条会话事件。 */
const event = (type: EventType, payload: unknown): SessionEvent => ({
  id: 'evt-1',
  type,
  sessionId: 'sess-cov-c',
  timestamp: '2026-01-01T00:00:00.000Z',
  payload,
});

test('非工具事件不产生活动', () => {
  const mapper = new AgUiActivityMapper();
  assert.deepEqual(mapper.eventsFor(event('assistant', { content: 'x' })), []);
});

test('tool_call → ACTIVITY_SNAPSHOT（TOOL_CALL）', () => {
  const mapper = new AgUiActivityMapper();
  const events = mapper.eventsFor(
    event('tool_call', { callId: 'c1', name: 'shell', args: { command: 'ls' } }),
  );
  assert.equal(events.length, 1);
  const snapshot = events[0] as AgUiActivitySnapshotEvent;
  assert.equal(snapshot.type, 'ACTIVITY_SNAPSHOT');
  assert.equal(snapshot.messageId, 'activity-tool-c1');
  assert.equal(snapshot.activityType, 'TOOL_CALL');
  assert.deepEqual(snapshot.content, {
    toolCallId: 'c1',
    name: 'shell',
    status: 'running',
    args: { command: 'ls' },
  });
  assert.equal(typeof snapshot.timestamp, 'number');
});

test('tool_call 缺 callId → 空数组；缺 args 回落 {}', () => {
  const mapper = new AgUiActivityMapper();
  assert.deepEqual(mapper.eventsFor(event('tool_call', { name: 'shell' })), []);
  const events = mapper.eventsFor(event('tool_call', { callId: 'c2', name: 'shell' }));
  const snapshot = events[0] as AgUiActivitySnapshotEvent;
  assert.deepEqual(snapshot.content, {
    toolCallId: 'c2',
    name: 'shell',
    status: 'running',
    args: {},
  });
});

test('subagent 调用 → SUBAGENT 活动（task / tools 显式透出）', () => {
  const mapper = new AgUiActivityMapper();
  const events = mapper.eventsFor(
    event('tool_call', {
      callId: 's1',
      name: TOOL_NAMES.subagent,
      args: { task: '调查', tools: ['read_file'], ignored: true },
    }),
  );
  const snapshot = events[0] as AgUiActivitySnapshotEvent;
  assert.equal(snapshot.messageId, 'activity-subagent-s1');
  assert.equal(snapshot.activityType, 'SUBAGENT');
  assert.deepEqual(snapshot.content, {
    toolCallId: 's1',
    name: 'subagent',
    status: 'running',
    args: { task: '调查', tools: ['read_file'], ignored: true },
    task: '调查',
    tools: ['read_file'],
  });
});

test('subagent 调用：无 task / tools 非数组 / args 非对象时不附加字段', () => {
  const mapper = new AgUiActivityMapper();
  const bare = mapper.eventsFor(
    event('tool_call', { callId: 's1', name: TOOL_NAMES.subagent, args: {} }),
  );
  assert.deepEqual((bare[0] as AgUiActivitySnapshotEvent).content, {
    toolCallId: 's1',
    name: 'subagent',
    status: 'running',
    args: {},
  });
  const weird = mapper.eventsFor(
    event('tool_call', {
      callId: 's2',
      name: TOOL_NAMES.subagent,
      args: { task: '', tools: 'not-array' },
    }),
  );
  assert.deepEqual((weird[0] as AgUiActivitySnapshotEvent).content, {
    toolCallId: 's2',
    name: 'subagent',
    status: 'running',
    args: { task: '', tools: 'not-array' },
  });
  const nonRecord = mapper.eventsFor(
    event('tool_call', { callId: 's3', name: TOOL_NAMES.subagent, args: 'raw' }),
  );
  const content = (nonRecord[0] as AgUiActivitySnapshotEvent).content as Record<string, unknown>;
  assert.equal(content['task'], undefined);
  assert.equal(content['tools'], undefined);
});

test('tool_result → ACTIVITY_DELTA（completed / failed + error）', () => {
  const mapper = new AgUiActivityMapper();
  mapper.eventsFor(event('tool_call', { callId: 'c1', name: 'shell', args: {} }));
  const done = mapper.eventsFor(event('tool_result', { callId: 'c1', ok: true, output: 'x' }));
  const delta = done[0] as AgUiActivityDeltaEvent;
  assert.equal(delta.type, 'ACTIVITY_DELTA');
  assert.equal(delta.messageId, 'activity-tool-c1');
  assert.equal(delta.activityType, 'TOOL_CALL');
  assert.deepEqual(delta.patch, [{ op: 'replace', path: '/status', value: 'completed' }]);

  mapper.eventsFor(event('tool_call', { callId: 'c2', name: 'shell', args: {} }));
  const failed = mapper.eventsFor(
    event('tool_result', { callId: 'c2', ok: false, error: 'boom' }),
  );
  assert.deepEqual((failed[0] as AgUiActivityDeltaEvent).patch, [
    { op: 'replace', path: '/status', value: 'failed' },
    { op: 'add', path: '/error', value: 'boom' },
  ]);
});

test('tool_result：失败但无 error 文案时只改状态', () => {
  const mapper = new AgUiActivityMapper();
  mapper.eventsFor(event('tool_call', { callId: 'c1', name: 'shell', args: {} }));
  const failed = mapper.eventsFor(event('tool_result', { callId: 'c1', ok: false }));
  assert.deepEqual((failed[0] as AgUiActivityDeltaEvent).patch, [
    { op: 'replace', path: '/status', value: 'failed' },
  ]);
});

test('tool_result：没有对应开始事件 / 缺 callId → 不伪造增量', () => {
  const mapper = new AgUiActivityMapper();
  assert.deepEqual(mapper.eventsFor(event('tool_result', { callId: 'ghost', ok: true })), []);
  assert.deepEqual(mapper.eventsFor(event('tool_result', { ok: true })), []);
});

test('活动结束后从进行中表移除：重复结果不再产出', () => {
  const mapper = new AgUiActivityMapper();
  mapper.eventsFor(event('tool_call', { callId: 'c1', name: 'shell', args: {} }));
  mapper.eventsFor(event('tool_result', { callId: 'c1', ok: true }));
  assert.deepEqual(mapper.eventsFor(event('tool_result', { callId: 'c1', ok: true })), []);
});

test('CR3：ACTIVITY_* 与 map 同口径打码（工具入参/错误文本里的凭据不得明文下发）', () => {
  const mapper = new AgUiActivityMapper();
  const started = mapper.eventsFor(
    event('tool_call', {
      callId: 'c-secret',
      name: 'webFetch',
      args: { url: 'https://x', headers: { authorization: 'Bearer sk-live-0123456789abcdef0123' } },
    }),
  );
  const snapshot = started[0] as AgUiActivitySnapshotEvent;
  const serialized = JSON.stringify(snapshot.content);
  assert.equal(serialized.includes('sk-live-0123456789abcdef0123'), false, '凭据形态必须打码');
  assert.equal(serialized.includes('Bearer sk-'), false, 'Bearer 文本形态必须打码');

  const finished = mapper.eventsFor(
    event('tool_result', { callId: 'c-secret', ok: false, error: 'fetch failed: Authorization: Bearer sk-live-0123456789abcdef0123' }),
  );
  const delta = finished[0] as AgUiActivityDeltaEvent;
  assert.equal(JSON.stringify(delta).includes('sk-live-0123456789abcdef0123'), false);
});
