/**
 * attestkern-200c · workbench 域缺口收口：事件枢纽的淘汰优先级（订阅者 / 挂起提问 / LRU）
 * 与工作台服务端的拒绝路径（无 Origin、损坏的百分号编码、无挂起提问的回答）。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';

import type { SessionEvent } from '../../../../src/index.ts';
import { MemoryStorage } from '../../../../src/index.ts';
import { WorkbenchHub, WorkbenchServer } from '../../../../src/workbench.ts';

/** 造一条会话事件。 */
const evOf = (sessionId: string, seq: number): SessionEvent => ({
  id: `${sessionId}-${String(seq)}`,
  type: 'user',
  sessionId,
  timestamp: `2026-12-06T00:00:${String(seq).padStart(2, '0')}Z`,
  seq,
  payload: { content: `第 ${String(seq)} 条` },
});

/** 连续发 n 条事件。 */
const emitMany = (hub: WorkbenchHub, sessionId: string, n: number, from = 1): void => {
  for (let seq = from; seq < from + n; seq += 1) hub.emit(evOf(sessionId, seq));
};

test('hub：订阅者抛非 Error 也被隔离（错误形态不决定扇出是否中断）', () => {
  const hub = new WorkbenchHub({ bufferLimit: 3 });
  const seen: number[] = [];
  hub.subscribe('s', () => {
    // 非 Error 抛出：日志路径必须走 String(error) 分支。
    throw 'not-an-error';
  });
  hub.subscribe('s', (event) => seen.push(event.seq ?? -1));
  assert.doesNotThrow(() => hub.emit(evOf('s', 1)));
  assert.deepEqual(seen, [1]);
});

test('hub：全局预算超限先淘汰空闲会话整段缓冲（evict 返回 true 后继续收缩）', () => {
  let tick = 0;
  const hub = new WorkbenchHub({
    bufferLimit: 100,
    maxBufferedEvents: 2,
    nowMs: () => {
      tick += 1;
      return tick;
    },
  });
  emitMany(hub, 'a', 1);
  emitMany(hub, 'b', 1);
  emitMany(hub, 'a', 1, 2);
  assert.strictEqual(hub.eventsOf('b').length, 0, '空闲会话 b 的整段缓冲被淘汰');
  assert.strictEqual(hub.eventsOf('a').length, 2);
  assert.ok(hub.bufferedEventCount() <= 2);
});

test('hub：无缓冲的会话在淘汰扫描中被跳过（不占候选）', () => {
  let tick = 0;
  const hub = new WorkbenchHub({
    bufferLimit: 100,
    maxBufferedEvents: 1,
    maxSessions: 10,
    nowMs: () => {
      tick += 1;
      return tick;
    },
  });
  const off = hub.subscribe('a', () => undefined);
  emitMany(hub, 'a', 1);
  // b 与 c 都因「预算已满且无可淘汰」而不获得缓冲。
  emitMany(hub, 'b', 1);
  emitMany(hub, 'c', 1);
  assert.strictEqual(hub.eventsOf('b').length, 0);
  assert.strictEqual(hub.eventsOf('c').length, 0);
  assert.strictEqual(hub.sessionInfos().length, 3, '会话注册表仍记录 b/c');
  off();
  // 退订后 a 变为可淘汰：下一次写入会把 a 的缓冲换出去。
  emitMany(hub, 'd', 1);
  assert.strictEqual(hub.eventsOf('a').length, 0);
  assert.strictEqual(hub.eventsOf('d').length, 1);
});

test('hub：有挂起提问的会话不被淘汰（pending 优先于 LRU）', async () => {
  const hub = new WorkbenchHub({ bufferLimit: 100, maxBufferedEvents: 1, maxSessions: 10 });
  emitMany(hub, 'a', 1);
  const pending = hub.ask([], { sessionId: 'a' } as never);
  emitMany(hub, 'b', 1);
  assert.strictEqual(hub.eventsOf('a').length, 1, '有挂起提问的会话缓冲保留');
  assert.strictEqual(hub.eventsOf('b').length, 0);
  hub.answer('a', []);
  await pending;
});

test('hub：会话注册表超限时淘汰最旧的空闲会话；全部活跃则暂时超限', () => {
  // 空闲最旧者被淘汰。
  const hub = new WorkbenchHub({ maxSessions: 2, bufferLimit: 10 });
  hub.subscribe('a', () => undefined);
  emitMany(hub, 'a', 1);
  emitMany(hub, 'b', 1);
  emitMany(hub, 'c', 1);
  assert.deepStrictEqual(
    hub.sessionInfos().map((info) => info.sessionId),
    ['a', 'c'],
    '有订阅者的 a 与当前 c 保留，空闲 b 被淘汰',
  );

  // 有挂起提问的会话同样不被淘汰。
  const pendingHub = new WorkbenchHub({ maxSessions: 2, bufferLimit: 10 });
  emitMany(pendingHub, 'a', 1);
  emitMany(pendingHub, 'b', 1);
  void pendingHub.ask([], { sessionId: 'a' } as never);
  emitMany(pendingHub, 'c', 1);
  assert.deepStrictEqual(
    pendingHub.sessionInfos().map((info) => info.sessionId),
    ['a', 'c'],
    '挂起提问的 a 保留，空闲 b 被淘汰',
  );

  // 全部活跃：宁可超限也不丢活跃会话。
  const busyHub = new WorkbenchHub({ maxSessions: 1, bufferLimit: 10 });
  busyHub.subscribe('a', () => undefined);
  emitMany(busyHub, 'a', 1);
  emitMany(busyHub, 'b', 1);
  assert.strictEqual(busyHub.sessionInfos().length, 2, '没有可淘汰候选时允许暂时超限');
});

test('server：无 Origin 的请求不被 CORS 拦截；损坏的百分号编码回 4xx 而不是崩', async () => {
  const storage = new MemoryStorage();
  await storage.save('s1', [evOf('s1', 1)]);
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const base = `http://127.0.0.1:${String(address.port)}`;
    const sessions = await fetch(`${base}/api/sessions`);
    assert.strictEqual(sessions.status, 200);
    // 损坏的百分号编码：decodeURIComponent 抛错必须被收敛成 HTTP 错误码。
    const broken = await fetch(`${base}/api/sessions/%E0%A4%A`);
    assert.strictEqual(broken.status >= 400 && broken.status < 500, true);
  } finally {
    await server.close();
  }
});

test('server：回答没有挂起提问的会话回 409', async () => {
  const storage = new MemoryStorage();
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const base = `http://127.0.0.1:${String(address.port)}`;
    const response = await fetch(`${base}/api/sessions/nobody/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [] }),
    });
    assert.strictEqual(response.status, 409);
  } finally {
    await server.close();
  }
});

test('server：SSE 回放对「存档里重复的同一条事件」按 id 去重', async () => {
  // 无 seq 的事件：续传去重（lastSent）不生效，必须由 id 去重集兜住。
  const duplicate: SessionEvent = {
    id: 'dup-id',
    type: 'user',
    sessionId: 's1',
    timestamp: '2026-12-06T00:00:01Z',
    payload: { content: '重复' },
  };
  const storage = {
    load: async (): Promise<readonly SessionEvent[]> => [duplicate, duplicate],
    list: async (): Promise<readonly { sessionId: string }[]> => [{ sessionId: 's1' }],
  } as unknown as MemoryStorage;
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  const controller = new AbortController();
  try {
    const response = await fetch(
      `http://127.0.0.1:${String(address.port)}/api/sessions/s1/events`,
      { headers: { accept: 'text/event-stream' }, signal: controller.signal },
    );
    assert.strictEqual(response.status, 200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    // 回放是一整批写出：读到第一块后给它一个短暂窗口收齐，然后不再等待直播流。
    for (let round = 0; round < 4; round += 1) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ readonly done: true; readonly value?: undefined }>((resolve) => {
          setTimeout(() => resolve({ done: true }), 250);
        }),
      ]);
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
      if (text.includes('dup-id')) break;
    }
    void reader.cancel().catch(() => undefined);
    const occurrences = (text.match(/dup-id/g) ?? []).length;
    assert.strictEqual(occurrences >= 1, true, '回放必须包含该事件');
    assert.strictEqual((text.match(/event: user/g) ?? []).length, 1, '同一条事件在回放中只能出现一次');
  } finally {
    controller.abort();
    await server.close();
  }
});
test('server：回滚后 SSE 序号回卷不得吞掉回滚墓碑与后续事件', async () => {
  const rollback: SessionEvent = {
    id: 's-rollback',
    type: 'rollback',
    sessionId: 's-rollback',
    timestamp: '2026-12-06T00:00:01Z',
    seq: 301,
    payload: { callId: 'c-rb', ok: true, note: '已回滚' },
  };
  const after: SessionEvent = {
    id: 's-after',
    type: 'system',
    sessionId: 's-rollback',
    timestamp: '2026-12-06T00:00:02Z',
    seq: 302,
    payload: { content: '回滚后' },
  };
  const storage = {
    load: async (): Promise<readonly SessionEvent[]> => [rollback, after],
    list: async (): Promise<readonly { sessionId: string }[]> => [{ sessionId: 's-rollback' }],
  } as unknown as MemoryStorage;
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  const controller = new AbortController();
  try {
    const response = await fetch(
      `http://127.0.0.1:${String(address.port)}/api/sessions/s-rollback/events`,
      {
        // 模拟回卷前已看到 seq=500 的长连接/重连。
        headers: { accept: 'text/event-stream', 'last-event-id': '500' },
        signal: controller.signal,
      },
    );
    assert.strictEqual(response.status, 200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (let round = 0; round < 4; round += 1) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ readonly done: true; readonly value?: undefined }>((resolve) => {
          setTimeout(() => resolve({ done: true }), 250);
        }),
      ]);
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
      if (text.includes('回滚后')) break;
    }
    void reader.cancel().catch(() => undefined);
    assert.match(text, /event: rollback/u, '回滚墓碑必须送达（它是新历史的起点）');
    assert.match(text, /event: system/u, '回滚后的事件必须继续送达');
    assert.match(text, /id: 302/u);
  } finally {
    controller.abort();
    await server.close();
  }
});
