/**
 * AG-UI 事件流的凭据打码（2026-12-05 CR P2）。
 *
 * AG-UI 是给第三方前端的 SSE：工具参数/结果/回合 diff 原样外发会把 token 送进浏览器与前端日志。
 * 判据：凭据键与高置信度文本形态被打码；计量字段（totalTokens 等）不被误伤。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { AgUiActivityMapper } from '../../src/protocols/agui/aguiActivityMapper.ts';
import { AgUiEventMapper } from '../../src/protocols/agui/aguiEventMapper.ts';

const mapper = (): AgUiEventMapper => new AgUiEventMapper({ threadId: 't', runId: 'r' });

const eventOf = (type: string, payload: Record<string, unknown>): SessionEvent => ({
  id: `e-${type}`,
  type: type as SessionEvent['type'],
  sessionId: 's',
  timestamp: '2026-12-06T00:00:00.000Z',
  seq: 1,
  payload,
});

test('tool_call：args 里的凭据键与 Bearer 文本被打码', () => {
  const events = mapper().map(eventOf('tool_call', {
    callId: 'c1',
    name: 'shell',
    args: { apiKey: 'sk-live-abcdefghijklmnop', command: 'curl -H "Authorization: Bearer abcdefgh12345678" x' },
  }));
  const args = events.find((entry) => entry.type === 'TOOL_CALL_ARGS');
  assert.ok(args !== undefined);
  const delta = String(args.delta);
  assert.doesNotMatch(delta, /sk-live-abcdefghijklmnop/u);
  assert.doesNotMatch(delta, /Bearer abcdefgh12345678/u);
  assert.match(delta, /redacted/u);
});

test('tool_result：输出里的高置信度密钥形态被打码', () => {
  const events = mapper().map(eventOf('tool_result', {
    callId: 'c1',
    ok: true,
    output: 'export OPENAI_API_KEY=sk-live-abcdefghijklmnop',
  }));
  const result = events.find((entry) => entry.type === 'TOOL_CALL_RESULT');
  assert.ok(result !== undefined);
  assert.doesNotMatch(String(result.content), /sk-live-abcdefghijklmnop/u);
});

test('model：usage 的 token 计数不被当成凭据误遮', () => {
  const events = mapper().map(eventOf('model', {
    usage: { promptTokens: 3, completionTokens: 4, totalTokens: 7 },
  }));
  const usage = events.find((entry) => entry.type === 'CUSTOM');
  assert.deepEqual(usage?.value, { promptTokens: 3, completionTokens: 4, totalTokens: 7 });
});

test('ACTIVITY_SNAPSHOT：自由文本形态的凭据同样被打码（与 TOOL_CALL_ARGS 同口径）', () => {
  // 2026-12-12 CR4/p16-2：ACTIVITY 分支此前只按键名打码——`command`/`content` 这类键名
  // 不像凭据，里面的 `Bearer sk-…` / `API_KEY=…` 会原样进第三方 SSE。
  const activities = new AgUiActivityMapper();
  const events = activities.eventsFor(eventOf('tool_call', {
    callId: 'c-redact',
    name: 'shell',
    args: {
      command: 'curl -H "Authorization: Bearer abcdefgh12345678" https://x',
      content: 'OPENAI_API_KEY=sk-live-abcdefghijklmnop',
      headers: { authorization: 'Bearer sk-live-abcdefghijklmnop' },
    },
  }));
  assert.equal(events.length, 1);
  const serialized = JSON.stringify(events[0]);
  assert.doesNotMatch(serialized, /sk-live-abcdefghijklmnop/u, '凭据形态必须打码');
  assert.doesNotMatch(serialized, /Bearer abcdefgh12345678/u, '自由文本 Bearer 必须打码');
  assert.match(serialized, /redacted/u);
});
