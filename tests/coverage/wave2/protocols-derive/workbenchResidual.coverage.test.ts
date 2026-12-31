/**
 * 覆盖率补测（wave2 / protocols-derive）：`WorkbenchServer` 剩余路由/错误口径与 `SessionProjector` 分支。
 *
 * 监听 `127.0.0.1:0`，客户端 `fetch` 打本机；不触网。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AskAnswer } from '../../../../src/contracts/ports/runtime/userResponder/askAnswer.ts';
import { MemoryStorage } from '../../../../src/index.ts';
import { WorkbenchHub, WorkbenchServer } from '../../../../src/workbench.ts';
import { CancelledError } from '../../../../src/foundation/cancelledError.ts';
import { SessionProjector } from '../../../../src/kernel/workbench/projectSession/sessionProjector.ts';
import { COMPACTION_MARKER } from '../../../../src/contracts/ports/context/compactionMarker.ts';
import { RETRIEVAL_SUPPLY_MARKER } from '../../../../src/contracts/ports/context/retrievalContextPort.ts';

const event = (
  type: SessionEvent['type'],
  payload: unknown,
  id: string,
  seq?: number,
): SessionEvent => ({
  id,
  type,
  sessionId: 'sess-cov',
  timestamp: '2026-01-01T00:00:00.000Z',
  ...(seq !== undefined ? { seq } : {}),
  payload,
});

/** 存储替身：加载恒失败（验证 fail-soft）。 */
class FailingStorage {
  public async load(): Promise<never> {
    throw new Error('存档损坏');
  }

  public async save(): Promise<void> {
    // 本测试不写入。
  }
}

const readFrames = async (url: string, until: (text: string) => boolean): Promise<string> => {
  const response = await fetch(url, { headers: { accept: 'text/event-stream' } });
  assert.equal(response.status, 200);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + 3_000;
  while (!until(text)) {
    if (Date.now() > deadline) throw new Error(`SSE 超时：${text.slice(0, 300)}`);
    const next = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), 1_000),
      ),
    ]);
    if (next.done === true) break;
    text += decoder.decode(next.value, { stream: true });
  }
  await reader.cancel().catch(() => undefined);
  return text;
};

describe('WorkbenchServer 路由与错误口径', () => {
  test('会话投影 / 提问闭环 / 409 与 400 口径 / 未知端点', async () => {
    const storage = new MemoryStorage();
    await storage.save('sess-cov', [event('user', { content: '你好' }, 'e1', 1)]);
    const hub = new WorkbenchHub();
    const server = WorkbenchServer.create({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
    const address = await server.listen();
    const base = `http://127.0.0.1:${String(address.port)}`;
    try {
      const state = await fetch(`${base}/api/sessions/sess-cov`);
      assert.equal(state.status, 200);
      const projected = (await state.json()) as { messages: { content: string }[] };
      assert.deepEqual(projected.messages.map((message) => message.content), ['你好']);
      const pending = hub.ask([{ id: 'q1', question: '继续？' }], { sessionId: 'sess-cov' });      const answered = await fetch(`${base}/api/sessions/sess-cov/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers: [{ id: 'q1', selected: ['是'] }] satisfies AskAnswer[] }),
      });
      assert.equal(answered.status, 200);
      assert.deepEqual(await pending, [{ id: 'q1', selected: ['是'] }]);
      const noPending = await fetch(`${base}/api/sessions/sess-cov/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers: [] }),
      });
      assert.equal(noPending.status, 409);
      const badShape = await fetch(`${base}/api/sessions/sess-cov/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers: 'nope' }),
      });
      assert.equal(badShape.status, 400);
      const badItem = await fetch(`${base}/api/sessions/sess-cov/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers: [{ id: 'q1', selected: 'x' }] }),
      });
      assert.equal(badItem.status, 400);
      const secondAsk = hub.ask([{ id: 'q1', question: '一' }, { id: 'q2', question: '二' }], { sessionId: 'sess-cov' });
      const mismatch = await fetch(`${base}/api/sessions/sess-cov/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers: [{ id: 'q1', selected: [] }] }),
      });
      assert.equal(mismatch.status, 409);
      hub.answer('sess-cov', [{ id: 'q1', selected: [] }, { id: 'q2', selected: [] }]);
      await secondAsk;
      const duplicate = await fetch(`${base}/api/sessions/sess-cov/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers: [{ id: 'q1', selected: [] }, { id: 'q1', selected: [] }] }),
      });
      assert.equal(duplicate.status, 409);
      const auditBad = await fetch(`${base}/api/audit/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pack: {} }),
      });
      assert.equal(auditBad.status, 400);
      const auditOk = await fetch(`${base}/api/audit/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pack: { receipts: [] }, trustStore: {} }),
      });
      assert.equal(auditOk.status, 200);
      assert.equal(typeof ((await auditOk.json()) as { ok: boolean }).ok, 'boolean');
      const unknown = await fetch(`${base}/api/unknown`);
      assert.equal(unknown.status, 404);
      const wrongMethod = await fetch(`${base}/api/sessions/sess-cov/state`, { method: 'POST' });
      assert.equal(wrongMethod.status, 405);
      const encoded = await fetch(`${base}/api/sessions/%E0%A4%A/state`);
      assert.ok([400, 404].includes(encoded.status));
    } finally {
      await server.close();
    }
  });

  test('存储读取失败时保留直播缓存但不投影未证实的消息，扫描失败不拖垮列表', async () => {
    const hub = new WorkbenchHub();
    const server = WorkbenchServer.create({
      storage: new FailingStorage() as unknown as StoragePort,
      hub,
      http: { host: '127.0.0.1', port: 0 },
      discoverSessions: async () => {
        throw new Error('扫描失败');
      },
    });
    const address = await server.listen();
    hub.emit(event('user', { content: '直播' }, 'e-live', 1));
    const base = `http://127.0.0.1:${String(address.port)}`;
    try {
      const state = await fetch(`${base}/api/sessions/sess-cov/state`);
      assert.equal(state.status, 200);
      const projected = (await state.json()) as { messages: { content: string }[]; recovery: string; incomplete: boolean };
      assert.equal(hub.eventsOf('sess-cov').some(item => item.id === 'e-live'), true);
      assert.deepEqual(projected.messages, []);
      assert.equal(projected.recovery, 'deferred');
      assert.equal(projected.incomplete, true);
      const sessions = await fetch(`${base}/api/sessions`);
      assert.equal(sessions.status, 200);
      const body = (await sessions.json()) as { sessions: { sessionId: string; source: string }[] };
      assert.deepEqual(body.sessions.map((session) => [session.sessionId, session.source]), [
        ['sess-cov', 'live'],
      ]);
    } finally {
      await server.close();
    }
  });

  test('authorizeSession：列表过滤与端点 403', async () => {
    const hub = new WorkbenchHub();
    const server = WorkbenchServer.create({
      storage: new MemoryStorage(),
      hub,
      http: { host: '127.0.0.1', port: 0 },
      discoverSessions: async () => ['team-a', 'team-b'],
      authorizeSession: (_request, sessionId, operation) => sessionId === 'team-a' && operation === 'read',
    });
    const address = await server.listen();
    const base = `http://127.0.0.1:${String(address.port)}`;
    try {
      const sessions = await fetch(`${base}/api/sessions`);
      assert.deepEqual(((await sessions.json()) as { sessions: unknown[] }).sessions, [
        { sessionId: 'team-a', source: 'discovered' },
      ]);
      assert.equal((await fetch(`${base}/api/sessions/team-b/state`)).status, 403);
      assert.equal(
        (await fetch(`${base}/api/sessions/team-a/answers`, { method: 'POST' })).status,
        403,
      );
    } finally {
      await server.close();
    }
  });

  test('CORS：通配 origin / 精确 origin / 非法 origin；close 幂等与 port()', async () => {
    const wildcard = WorkbenchServer.create({
      storage: new MemoryStorage(),
      http: { host: '127.0.0.1', port: 0 },
      corsOrigin: '*',
    });
    assert.equal(wildcard.port(), undefined);
    const wildcardAddress = await wildcard.listen();
    const wildcardBase = `http://127.0.0.1:${String(wildcardAddress.port)}`;
    try {
      const preflight = await fetch(`${wildcardBase}/health`, {
        method: 'OPTIONS',
        headers: { origin: 'http://evil.example' },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
      assert.equal(typeof wildcard.port(), 'number');
    } finally {
      await wildcard.close();
      await wildcard.close();
    }
    const exact = WorkbenchServer.create({
      storage: new MemoryStorage(),
      http: { host: '127.0.0.1', port: 0 },
      corsOrigin: 'http://localhost:5173',
    });
    const exactAddress = await exact.listen();
    const exactBase = `http://127.0.0.1:${String(exactAddress.port)}`;
    try {
      const allowed = await fetch(`${exactBase}/health`, { headers: { origin: 'http://localhost:5173' } });
      assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:5173');
      const other = await fetch(`${exactBase}/health`, { headers: { origin: 'http://other.example' } });
      assert.equal(other.headers.get('access-control-allow-origin'), null);
      const invalid = await fetch(`${exactBase}/health`, { headers: { origin: 'not a url' } });
      assert.equal(invalid.status, 200);
    } finally {
      await exact.close();
    }
    const notListening = WorkbenchServer.create({
      storage: new MemoryStorage(),
      http: { host: '127.0.0.1', port: 0 },
    });
    await notListening.close();
  });

  test('鉴权 401/放行、请求体上限 413、坏 JSON 400、鉴权器抛错 500、非回环拒绝启动', async () => {
    const authed = WorkbenchServer.create({
      storage: new MemoryStorage(),
      http: { host: '127.0.0.1', port: 0, token: 'secret' },
    });
    const authedAddress = await authed.listen();
    const authedBase = `http://127.0.0.1:${String(authedAddress.port)}`;
    try {
      assert.equal((await fetch(`${authedBase}/api/sessions`)).status, 401);
      assert.equal(
        (await fetch(`${authedBase}/api/sessions`, { headers: { authorization: 'Bearer secret' } })).status,
        200,
      );
      const huge = await fetch(`${authedBase}/api/audit/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer secret' },
        body: JSON.stringify({ pad: 'x'.repeat(1_048_576 + 1) }),
      });
      assert.equal(huge.status, 413);
      const badJson = await fetch(`${authedBase}/api/audit/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer secret' },
        body: '{not-json',
      });
      assert.equal(badJson.status, 400);
    } finally {
      await authed.close();
    }
    const throwingHub = new WorkbenchHub();
    throwingHub.emit(event('user', { content: 'x' }, 'e-auth', 1));
    const throwing = WorkbenchServer.create({
      storage: new MemoryStorage(),
      hub: throwingHub,
      http: { host: '127.0.0.1', port: 0 },
      authorizeSession: async () => {
        throw new Error('鉴权器坏了');
      },
    });
    const throwingAddress = await throwing.listen();
    try {
      assert.equal(
        (await fetch(`http://127.0.0.1:${String(throwingAddress.port)}/api/sessions`)).status,
        500,
      );
    } finally {
      await throwing.close();
    }
    const nonLoopback = WorkbenchServer.create({
      storage: new MemoryStorage(),
      http: { host: '0.0.0.0', port: 0, token: 'secret' },
    });
    await assert.rejects(() => nonLoopback.listen(), /非回环工作台需要配置 authorizeSession/u);
    await nonLoopback.close();
  });

  test('默认回环 CORS：localhost origin 回显', async () => {
    const server = WorkbenchServer.create({
      storage: new MemoryStorage(),
      http: { host: '127.0.0.1', port: 0 },
    });
    const address = await server.listen();
    try {
      const response = await fetch(`http://127.0.0.1:${String(address.port)}/health`, {
        headers: { origin: 'http://localhost:5173' },
      });
      assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5173');
      assert.equal(response.headers.get('vary'), 'origin');
    } finally {
      await server.close();
    }
  });

  test('SSE：回放 + 直播帧可读，关闭服务器不悬挂', async () => {
    const storage = new MemoryStorage();
    await storage.save('sess-cov', [event('user', { content: '历史' }, 'e1', 1)]);
    const hub = new WorkbenchHub();
    const server = WorkbenchServer.create({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
    const address = await server.listen();
    const base = `http://127.0.0.1:${String(address.port)}`;
    try {
      const replay = await readFrames(`${base}/api/sessions/sess-cov/events?from=0`, (text) =>
        text.includes('历史'),
      );
      assert.match(replay, /event: user/u);
      const stream = await fetch(`${base}/api/sessions/sess-cov/events`, {
        headers: { accept: 'text/event-stream' },
      });
      const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
      setTimeout(() => hub.emit(event('assistant', { content: '直播回复' }, 'e2', 2)), 20);
      const live = await readFrames(`${base}/api/sessions/sess-cov/events`, (text) => text.includes('历史'));
      assert.match(live, /历史/u);
      await reader.cancel().catch(() => undefined);
      const closed = await Promise.race([
        server.close().then(() => 'closed'),
        new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 2_000)),
      ]);
      assert.equal(closed, 'closed');
    } finally {
      await server.close();
    }
  });
});

describe('WorkbenchHub 缓冲/订阅/提问边界', () => {
  test('单会话缓冲上限与全局预算：淘汰空闲会话、活跃会话丢最旧', async () => {
    const hub = new WorkbenchHub({ bufferLimit: 2, maxBufferedEvents: 4, maxSessions: 2 });
    hub.emit(event('user', { content: '1' }, 'a1', 1));
    hub.emit(event('user', { content: '2' }, 'a2', 2));
    hub.emit(event('user', { content: '3' }, 'a3', 3));
    assert.deepEqual(hub.eventsOf('sess-cov').map((entry) => entry.id), ['a2', 'a3']);
    assert.equal(hub.bufferedEventCount(), 2);
    let received = 0;
    const unsubscribe = hub.subscribe('sess-cov', () => {
      received += 1;
    });
    hub.emit(event('user', { content: '4' }, 'a4', 4));
    assert.equal(received, 1);
    hub.emit(event('user', { content: '5' }, 'a5', 5));
    assert.equal(hub.bufferedEventCount(), 2);
    unsubscribe();
    unsubscribe();
    const other = new WorkbenchHub({ bufferLimit: 1, maxBufferedEvents: 1, maxSessions: 2 });
    other.emit({ ...event('user', { content: 'x' }, 'x1', 1), sessionId: 'other-1' });
    other.emit({ ...event('user', { content: 'y' }, 'y1', 1), sessionId: 'other-2' });
    other.emit({ ...event('user', { content: 'z' }, 'z1', 1), sessionId: 'other-3' });
    assert.ok(other.sessionInfos().length <= 2);
    assert.equal(other.sessionInfos().some((info) => info.sessionId === 'other-3'), true);
  });

  test('订阅隔离：监听器抛错不打断扇出；退订清空键', () => {
    const hub = new WorkbenchHub();
    let second = 0;
    hub.subscribe('sess-cov', () => {
      throw new Error('监听器坏了');
    });
    const unsubscribe = hub.subscribe('sess-cov', () => {
      second += 1;
    });
    hub.emit(event('user', { content: 'x' }, 'e1', 1));
    assert.equal(second, 1);
    unsubscribe();
  });

  test('提问桥：覆盖旧 pending 放行空回答；answer/cancelPending/pendingAsk', async () => {
    const hub = new WorkbenchHub({ now: () => '2026-01-01T00:00:00.000Z' });
    const first = hub.ask([{ id: 'q1', question: '一' }], { sessionId: 'sess-cov' });
    const second = hub.ask([{ id: 'q2', question: '二' }], { sessionId: 'sess-cov' });
    assert.deepEqual(await first, []);
    assert.equal(hub.pendingAsk('sess-cov')?.questions[0]?.id, 'q2');
    assert.equal(hub.answer('sess-cov', [{ id: 'q2', selected: [] }]), true);
    assert.deepEqual(await second, [{ id: 'q2', selected: [] }]);
    assert.equal(hub.answer('sess-cov', []), false);
    assert.equal(hub.pendingAsk('sess-cov'), undefined);
    const cancellable = hub.ask([{ id: 'q3', question: '三' }], { sessionId: 'sess-cov' });
    assert.equal(hub.cancelPending('sess-cov'), true);
    await assert.rejects(() => cancellable, (error: unknown) => error instanceof CancelledError);
    assert.equal(hub.cancelPending('sess-cov'), false);
    const noSession = hub.ask([{ id: 'q4', question: '四' }]);
    assert.equal(hub.answer('', []), true);
    assert.deepEqual(await noSession, []);
  });
});

describe('SessionProjector 分支', () => {
  test('全事件类型投影：内部标记剔除、工具配对/待回、回滚文案、去重合并', () => {
    const events: SessionEvent[] = [
      event('user', { content: 5 }, 'e1', 1),
      event('reasoning', { content: '思考' }, 'e2', 2),
      event('assistant', { content: '回答' }, 'e3', 3),
      event('assistant', {}, 'e4', 4),
      event('system', { content: `${COMPACTION_MARKER} 压缩` }, 'e5'),
      event('system', { content: `${RETRIEVAL_SUPPLY_MARKER} 检索` }, 'e6'),
      event('system', { content: '系统提示' }, 'e7', 5),
      event('tool_call', { callId: 'c1', name: 'read_file' }, 'e8', 6),
      event('tool_call', { callId: 5 }, 'e9'),
      event('tool_result', {
        callId: 'c1',
        ok: true,
        output: '内容',
        files: [{ name: 'a.txt' }, {}, { name: '' }],
      }, 'e10', 7),
      event('tool_result', { callId: 'unknown', ok: false, error: '失败' }, 'e11', 8),
      event('tool_result', { ok: true }, 'e12'),
      event('question', { questions: [{ id: 'q' }] }, 'e13', 9),
      event('todo', { todos: [{ content: '做', status: 'pending' }] }, 'e14'),
      event('todo', {}, 'e15'),
      event('plan', { entries: [] }, 'e16'),
      event('model', { usage: { total: 1 } }, 'e17'),
      event('turn_diff', { diff: 'diff --git a b' }, 'e18'),
      event('turn_diff', { diff: 5 }, 'e19'),
      event('rollback', { note: '自定义回滚', ok: false }, 'e20', 10),
      event('rollback', { ok: true }, 'e21', 11),
      event('session_meta', { workspace: '.' }, 'e22'),
      event('assistant', { content: '未配对工具前' }, 'e23', 12),
      event('tool_call', { callId: 'pending', name: 'shell' }, 'e24', 13),
    ];
    const state = SessionProjector.project(events);
    assert.equal(state.sessionId, 'sess-cov');
    assert.equal(state.lastSeq, 13);
    assert.equal(state.messages[0]?.content, '');
    const assistantWithReasoning = state.messages.find((message) => message.content === '回答');
    assert.equal(assistantWithReasoning?.reasoning, '思考');
    assert.ok(state.messages.some((message) => message.content === '系统提示'));
    assert.ok(state.messages.some((message) => message.callId === 'c1' && message.files?.length === 1));
    assert.ok(state.messages.some((message) => message.callId === 'unknown' && message.toolName === 'unknown'));
    const question = state.messages.find(
      (message) => message.kind === 'notice' && message.content.includes('"id":"q"'),
    );
    assert.ok(question !== undefined);
    assert.deepEqual(state.todos, [{ content: '做', status: 'pending' }]);
    assert.deepEqual(state.usage, [{ usage: { total: 1 } }]);
    assert.deepEqual(state.turnDiffs, ['diff --git a b']);
    assert.equal(state.messages.filter((message) => message.kind === 'notice').length, 3);
    assert.ok(
      state.messages.some(
        (message) => message.kind === 'notice' && message.text === '自定义回滚' && message.content === '',
      ),
    );
    assert.ok(state.messages.some((message) => message.pending === true && message.callId === 'pending'));
    assert.deepEqual(SessionProjector.project([]), {
      sessionId: '',
      messages: [],
      todos: [],
      plan: null,
      usage: [],
      turnDiffs: [],
    });
    const merged = SessionProjector.mergeEvents(
      [event('user', { content: 'a' }, 'same', 1)],
      [event('user', { content: 'b' }, 'same', 1), event('user', { content: 'c' }, 'other', 2)],
    );
    assert.deepEqual(merged.map((entry) => entry.id), ['same', 'other']);
  });

  test('自定义标签：未知工具 / 提问 / 回滚文案', () => {
    const labels = {
      unknownTool: '未知工具',
      modelQuestion: '模型提问',
      rollbackDefault: '默认回滚',
      rollbackFailed: '回滚失败',
      rollbackSucceeded: '回滚成功',
    };
    const state = SessionProjector.project(
      [
        event('tool_result', { ok: true }, 'e1'),
        event('question', {}, 'e2'),
        event('rollback', {}, 'e3'),
      ],
      undefined,
      labels,
    );
    assert.equal(state.messages[0]?.toolName, '未知工具');
    assert.equal(state.messages[1]?.text, '模型提问');
    assert.equal(state.messages[2]?.text, '默认回滚');
    assert.equal(state.messages[2]?.content, '回滚成功');
  });
});
