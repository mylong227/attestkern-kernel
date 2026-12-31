import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { JsonlStorage, MemoryStorage, type SessionEvent } from '../../src/index.ts';
import { SessionProjector, WorkbenchHub, WorkbenchServer } from '../../src/workbench.ts';

const message = (seq: number, side = 'old'): SessionEvent => ({
  id: side + '-' + seq, seq, type: 'user', sessionId: 's', timestamp: '2026-12-30T00:00:00.000Z',
  payload: { content: side + '-' + seq },
});

test('存档换代后读取失败，工作台不得用上一代事件填充视图', async () => {
  const storage = new MemoryStorage();
  const hub = new WorkbenchHub();
  await storage.save('s', old);
  for (const event of old) hub.emit(event);
  await storage.save('s', prefix);
  const { url } = await open(storage, hub);
  vi.spyOn(storage, 'load').mockRejectedValue(new Error('storage offline'));
  const response = await fetch(url + '/state');
  const text = await response.text();
  assert.doesNotMatch(text, /old-\d+/u);
  assert.doesNotMatch(text, /storage offline/u);
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(text).recovery, 'deferred');
  assert.equal(JSON.parse(text).incomplete, true);
});
const prefix = Array.from({ length: 8 }, (_, index) => message(index + 1));
const old = [...prefix, ...[9, 10, 11, 12].map(seq => message(seq))];
const replacement = [...prefix, ...[9, 10, 11].map(seq => message(seq, 'new'))];

const open = async (storage: MemoryStorage | JsonlStorage, hub = new WorkbenchHub()) => {
  const server = WorkbenchServer.create({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  onTestFinished(() => server.close());
  return { hub, url: 'http://127.0.0.1:' + address.port + '/api/sessions/s' };
};

const frames = async (url: string, headers: Record<string, string> = {}) => {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const next = async () => {
    for (;;) {
      const boundary = buffer.indexOf('\n\n');
      if (boundary < 0) {
        const { done, value } = await reader.read();
        assert.equal(done, false, 'unexpected end of event stream');
        buffer += decoder.decode(value, { stream: true });
        assert.ok(buffer.length < 2_000_000);
        continue;
      }
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = /^data: (.+)$/mu.exec(frame)?.[1];
      if (data) return { type: /^event: (.+)$/mu.exec(frame)?.[1], id: /^id: (.+)$/mu.exec(frame)?.[1], data };
    }
  };
  return { next, close: () => reader.cancel() };
};

test.each([10, 12])('R16-5 重启后无回卷标记，旧游标 %i 不能把新后缀当作已读', async cursor => {
  const root = await mkdtemp(join(tmpdir(), 'sse-recovery-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const writer = new JsonlStorage(root);
  await writer.save('s', old);
  const client = old.slice(0, cursor);
  await writer.save('s', prefix);
  await writer.save('s', replacement);
  const { hub, url } = await open(new JsonlStorage(root));
  const other: string[] = [];
  const unsubscribe = hub.subscribe('s', event => other.push(event.id));
  const connection = await frames(url + '/events', { 'last-event-id': String(cursor) });
  try {
    const snapshot = await connection.next();
    assert.equal(snapshot.type, 'snapshot');
    assert.equal(snapshot.id, undefined);
    const view = JSON.parse(snapshot.data) as { events: SessionEvent[]; head: { eventId: string; seq: number } };
    client.splice(0, client.length, ...view.events);
    assert.deepEqual(client, replacement);
    assert.equal(view.head.seq, 11);
    assert.equal(view.head.eventId, 'new-11');
    assert.deepEqual(other, []);
    hub.emit(message(12, 'new'));
    if (cursor === 10) assert.equal((await connection.next()).id, '11');
    const live = await connection.next();
    assert.equal(live.id, '12');
    assert.equal(JSON.parse(live.data).id, 'new-12');
    assert.deepEqual(other, ['new-12']);
  } finally {
    await connection.close();
    unsubscribe();
  }
});

test.each([3, 20])('R16-5 保留和淘汰回滚标记后均不会把旧后缀带入快照，缓冲容量 %i', async bufferLimit => {
  const storage = new MemoryStorage();
  await storage.save('s', replacement);
  const hub = new WorkbenchHub({ bufferLimit });
  for (const event of old) hub.emit(event);
  hub.emit({ ...message(8, 'rewind'), type: 'rollback', payload: { eventCount: 8 } });
  for (const event of replacement.slice(8)) hub.emit(event);
  const { url } = await open(storage, hub);
  const stream = await frames(url + '/events?from=10');
  try {
    const snapshot = await stream.next();
    assert.equal(snapshot.type, 'snapshot');
    assert.deepEqual(JSON.parse(snapshot.data).events, replacement);
  } finally {
    await stream.close();
  }
});

test('R16-5 取消订阅后到达的活动、提问与重置回调不会影响新连接', async () => {
  const { hub, url } = await open(new MemoryStorage());
  const activity = vi.spyOn(hub, 'subscribe');
  const question = vi.spyOn(hub, 'subscribeAsk');
  const reset = vi.spyOn(hub, 'subscribeReset');
  const previous = await frames(url + '/events?view=snapshot');
  assert.equal((await previous.next()).type, 'snapshot');
  const lateEvent = activity.mock.calls[0]![1];
  const lateQuestion = question.mock.calls[0]![1];
  const lateReset = reset.mock.calls[0]![1];
  hub.historyChanged('s');
  assert.equal((await previous.next()).type, 'resync');
  await previous.close();
  const current = await frames(url + '/events?view=snapshot');
  try {
    assert.equal((await current.next()).type, 'snapshot');
    lateEvent(message(1, 'late'));
    lateQuestion();
    lateReset();
    hub.emit(message(1, 'current'));
    const first = await current.next();
    assert.equal(first.id, '1');
    assert.equal(JSON.parse(first.data).id, 'current-1');
  } finally {
    await current.close();
  }
});

test('R16-3 非法或超限回答不消费待答问题，提交正确答案后只唤醒一次', async () => {
  const { hub, url } = await open(new MemoryStorage());
  const pending = hub.ask([{ id: 'q', question: 'ready?' }], { sessionId: 's' });
  const post = (body: string) => fetch(url + '/answers', {
    method: 'POST', body, headers: { 'content-type': 'application/json' },
  });
  try {
    assert.equal((await post('{"answers":')).status, 400);
    assert.equal((await post('x'.repeat(1024 * 1024 + 1))).status, 413);
    assert.ok(hub.pendingAsk('s'));
    const answers = [{ id: 'q', selected: ['yes'] }];
    const accepted = await post(JSON.stringify({ answers }));
    assert.equal(accepted.ok, true);
    assert.deepEqual(await pending, answers);
    assert.equal(hub.pendingAsk('s'), undefined);
    assert.equal((await post(JSON.stringify({ answers }))).ok, false);
  } finally {
    hub.cancelPending('s');
  }
});

test('R16-3 单个提问观察者失败不阻断回答、关闭通知和后续观察者', async () => {
  const hub = new WorkbenchHub();
  const observed: boolean[] = [];
  const off = hub.subscribeAsk('s', () => assert.fail('observer unavailable'));
  const unsubscribe = hub.subscribeAsk('s', () => { observed.push(Boolean(hub.pendingAsk('s'))); });
  const pending = hub.ask([{ id: 'q', question: 'ready?' }], { sessionId: 's' });
  const answer = [{ id: 'q', selected: ['yes'] }];
  assert.equal(hub.answer('s', answer), true);
  assert.deepEqual(await pending, answer);
  assert.deepEqual(observed, [true, false]);
  off();
  unsubscribe();
});

test('R16-5 宿主提供重复事件身份时不向订阅者下发不可信视图', async () => {
  const server = WorkbenchServer.create({
    storage: new MemoryStorage(), http: { host: '127.0.0.1', port: 0 },
    sessionView: async () => ({
      sessionId: 's', active: false, recovery: 'none', pending: [],
      events: [message(1), { ...message(2), id: message(1).id }],
    }),
  });
  const address = await server.listen();
  onTestFinished(() => server.close());
  const stream = await frames('http://127.0.0.1:' + address.port + '/api/sessions/s/events?view=snapshot');
  try {
    const first = await stream.next();
    assert.equal(first.type, 'resync');
    assert.equal(JSON.parse(first.data).reason, 'identity');
    assert.doesNotMatch(first.data, /old-1/u);
  } finally {
    await stream.close();
  }
});

test('R16-5 回放期间的队列发生跳号时丢弃其余缓存，不把错误后缀发给客户端', async () => {
  const storage = new MemoryStorage();
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  vi.spyOn(storage, 'load').mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [message(1)];
  });
  const { hub, url } = await open(storage);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    await started.promise;
    hub.emit(message(3));
    hub.emit(message(4));
    release.resolve();
    assert.equal((await stream.next()).type, 'snapshot');
    const second = await stream.next();
    assert.equal(second.type, 'resync');
    assert.equal(JSON.parse(second.data).reason, 'sequence');
  } finally {
    release.resolve();
    await stream.close();
  }
});

test.each([true, false])('R16-3 旧客户端首次回放期间提问，已答 %s，只补一次仍有效的通知', async answered => {
  const storage = new MemoryStorage();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(storage, 'load').mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [message(1)];
  });
  const { hub, url } = await open(storage);
  const stream = await frames(url + '/events');
  try {
    await started.promise;
    const pending = hub.ask([{ id: 'q', question: 'ready?' }], { sessionId: 's' });
    const answer = [{ id: 'q', selected: ['yes'] }];
    if (answered) assert.equal(hub.answer('s', answer), true);
    release.resolve();
    assert.equal((await stream.next()).id, '1');
    hub.emit(message(2));
    if (!answered) {
      const question = await stream.next();
      assert.equal(question.type, 'question');
      assert.equal(question.id, undefined);
      assert.equal(JSON.parse(question.data).pendingAsk.questions[0].id, 'q');
    }
    assert.equal((await stream.next()).id, '2');
    if (!answered) assert.equal(hub.answer('s', answer), true);
    assert.deepEqual(await pending, answer);
  } finally {
    release.resolve();
    hub.cancelPending('s');
    await stream.close();
  }
});

test('R16-5 缓存分歧时只接受重新对齐到存档尾部的连续后缀，排除临时提问和跳号', () => {
  const { seq: _seq, ...question } = message(9, 'ask');
  const live: SessionEvent[] = [
    message(7, 'other'), message(9, 'unproven'), message(7), message(8),
    { ...question, type: 'question' }, message(9), message(9), message(11),
  ];
  assert.deepEqual(SessionProjector.mergeEvents(prefix, live), old.slice(0, 9));
  assert.deepEqual(SessionProjector.mergeEvents([], [message(2)]), []);
  assert.deepEqual(SessionProjector.mergeEvents([], [message(1), message(2)]), prefix.slice(0, 2));
});

test('R16-5 旧客户端回放单条超出缓冲容量时要求重新同步，不继续下发后续事件', async () => {
  const storage = new MemoryStorage();
  const huge = { ...message(1), payload: { content: 'x'.repeat(8 * 1024 * 1024) } };
  await storage.save('s', [huge, message(2)]);
  const { url } = await open(storage);
  const stream = await frames(url + '/events');
  try {
    const first = await stream.next();
    assert.equal(first.type, 'resync');
    assert.equal(JSON.parse(first.data).reason, 'backpressure');
  } finally {
    await stream.close();
  }
});

test('R16-5 与刚投递的事件 ID 相同也要核对历史版本', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', prefix);
  const { url, hub } = await open(storage);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    assert.equal((await stream.next()).type, 'snapshot');
    await storage.save('s', replacement);
    hub.emit(message(8));
    const first = await stream.next();
    assert.equal(first.type, 'resync');
    assert.equal(JSON.parse(first.data).reason, 'history-changed');
  } finally {
    await stream.close();
  }
});

test('R16-5 独立直播已经收到快照之后存档被替换，新 9 也不能接到旧 8 后面', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', prefix);
  const { hub, url } = await open(storage);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    const snapshot = await stream.next();
    assert.deepEqual(JSON.parse(snapshot.data).events, prefix);
    await storage.save('s', [...prefix.slice(0, 7), message(8, 'replacement')]);
    hub.emit(message(9, 'replacement'));
    const frame = await stream.next();
    assert.equal(frame.type, 'resync');
    assert.equal(JSON.parse(frame.data).reason, 'history-changed');
  } finally {
    await stream.close();
  }
});

test('R16-5 读取过程中同序号更换分支，旧第 8 条不得与新第 9 条相连', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', prefix);
  const { hub, url } = await open(storage);
  const load = storage.load.bind(storage);
  const replacement = [...prefix.slice(0, 7), message(8, 'branch')];
  vi.spyOn(storage, 'load').mockImplementationOnce(async id => {
    const stale = await load(id);
    await storage.save(id, replacement);
    hub.emit(message(9, 'branch'));
    return stale;
  });
  const stream = await frames(url + '/events?view=snapshot');
  try {
    const frame = await stream.next();
    assert.doesNotMatch(frame.data, /old-8/u);
    if (frame.type === 'snapshot') {
      assert.deepEqual(JSON.parse(frame.data).events.slice(0, 8), replacement);
    } else assert.equal(frame.type, 'resync');
  } finally {
    await stream.close();
  }
});

test('R16-5 空历史不能用第 12 条开始直播', async () => {
  const { hub, url } = await open(new MemoryStorage());
  const stream = await frames(url + '/events?view=snapshot');
  try {
    assert.equal((await stream.next()).type, 'snapshot');
    hub.emit(message(12));
    assert.equal((await stream.next()).type, 'resync');
  } finally {
    await stream.close();
  }
});

test('R16-3 订阅后才开始的真实提问立即可见，回答前不需要额外持久化事件', async () => {
  const storage = new MemoryStorage();
  const { hub, url } = await open(storage);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    assert.equal((await stream.next()).type, 'snapshot');
    const pending = hub.ask([{ id: 'q1', question: 'ready?' }], { sessionId: 's' });
    const update = await stream.next();
    assert.equal(update.id, undefined);
    assert.equal(update.type, 'question');
    assert.equal(JSON.parse(update.data).pendingAsk.questions[0].id, 'q1');
    const state = await (await fetch(url + '/state')).json();
    expect(state).toMatchObject({ pendingAsk: { questions: [{ id: 'q1' }] } });
    const answer = [{ id: 'q1', selected: ['yes'] }];
    assert.equal(hub.answer('s', answer), true);
    assert.deepEqual(await pending, answer);
    const closed = await stream.next();
    assert.equal(closed.type, 'question');
    assert.equal(JSON.parse(closed.data).pendingAsk, null);
    assert.deepEqual(await storage.load('s'), []);
  } finally {
    hub.cancelPending('s');
    await stream.close();
  }
});

test.each(['view', 'event'])('R16-5 已授权 s 时拒绝注入的跨会话 %s，HTTP 和 SSE 均不泄露内容', async mismatch => {
  const sessionId = mismatch === 'view' ? 'other' : 's';
  const server = WorkbenchServer.create({
    storage: new MemoryStorage(), http: { host: '127.0.0.1', port: 0 },
    authorizeSession: (_request, id) => id === 's',
    sessionView: async () => ({
      sessionId, active: false, recovery: 'none', pending: [],
      events: [{ ...message(1, 'private'), sessionId: 'other' }],
    }),
  });
  const address = await server.listen();
  onTestFinished(() => server.close());
  const url = 'http://127.0.0.1:' + address.port + '/api/sessions/s';
  for (const suffix of ['', '/state']) {
    const state = await fetch(url + suffix);
    assert.equal(state.ok, false);
    assert.doesNotMatch(await state.text(), /private-1/u);
  }
  const stream = await frames(url + '/events?view=snapshot');
  try {
    const frame = await stream.next();
    assert.equal(frame.type, 'resync');
    assert.doesNotMatch(frame.data, /private-1/u);
  } finally {
    await stream.close();
  }
});

test('R16 临时提问不占用存档序号，直播继续投递下一条持久事件', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', prefix);
  const { url, hub } = await open(storage);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    assert.equal((await stream.next()).type, 'snapshot');
    const { seq: _seq, ...event } = message(9, 'ephemeral');
    hub.emit({ ...event, type: 'question', payload: { questions: [{ id: 'q', question: 'ready?' }] } });
    hub.emit(message(9));
    const question = await stream.next();
    assert.equal(question.type, 'question');
    assert.equal(question.id, undefined);
    assert.equal((await stream.next()).id, '9');
  } finally {
    await stream.close();
  }
});

test('R16-5 过大快照明确结束重试，避免客户端永久重连', async () => {
  const storage = new MemoryStorage();
  const huge = { ...message(1), payload: { content: 'a'.repeat(8 * 1024 * 1024) } };
  await storage.save('s', [huge]);
  const { url } = await open(storage);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    const result = await stream.next();
    assert.equal(result.type, 'resync');
    assert.equal(JSON.parse(result.data).reason, 'snapshot-too-large');
    assert.equal(JSON.parse(result.data).retryable, false);
  } finally {
    await stream.close();
  }
});

test('R16-5 独立服务缓存为 1 至 12，另一宿主回卷到 8 后不拼接未证实的旧后缀', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', old);
  const hub = new WorkbenchHub();
  for (const event of old) hub.emit(event);
  await storage.save('s', prefix);
  const { url } = await open(storage, hub);
  const state = await (await fetch(url + '/state')).text();
  assert.doesNotMatch(state, /old-(?:9|10|11|12)/u);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    const snapshot = await stream.next();
    assert.equal(snapshot.type, 'snapshot');
    assert.deepEqual(JSON.parse(snapshot.data).events, prefix);
  } finally {
    await stream.close();
  }
});

test('R16-5 回卷后内存缓存计数准确，清理覆盖旧后缀且不干扰其他会话', () => {
  const hub = new WorkbenchHub();
  for (const event of prefix) hub.emit(event);
  hub.emit({ ...message(9), type: 'rollback' });
  assert.equal(hub.bufferedEventCount(), 9);
  hub.emit({ ...message(7, 'replaced'), type: 'rollback' });
  hub.emit({ ...message(1), sessionId: 'other' });
  assert.equal(hub.bufferedEventCount(), 8);
  hub.historyChanged('s');
  hub.historyChanged('s');
  assert.equal(hub.bufferedEventCount(), 1);
  assert.equal(hub.eventsOf('other').length, 1);
  assert.deepEqual(hub.eventsOf('s'), []);
});

test('R16-5 加载窗口发生重叠与后继直播，先替换到相同头部再按序只补一次', async () => {
  const storage = new MemoryStorage();
  const ready = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(storage, 'load').mockImplementationOnce(async () => {
    ready.resolve();
    await release.promise;
    return prefix;
  });
  const { hub, url } = await open(storage);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    await ready.promise;
    hub.emit(message(8));
    hub.emit(message(9));
    release.resolve();
    const first = await stream.next();
    assert.equal(first.type, 'snapshot');
    const snapshot = JSON.parse(first.data) as { events: SessionEvent[] };
    hub.emit(message(9));
    hub.emit(message(10));
    const ids = snapshot.events.map(event => event.id);
    while (ids.length < 10) ids.push(JSON.parse((await stream.next()).data).id);
    assert.deepEqual(ids, old.slice(0, 10).map(event => event.id));
  } finally {
    release.resolve();
    await stream.close();
  }
});

test.each(['wrong-session', 'duplicate-id', 'gap', 'load-failure'])('R16-5 不可信快照 %s 不进入普通连接', async reason => {
  const storage = new MemoryStorage();
  const secret = { ...message(2, 'private'), payload: { content: 'do-not-send' } };
  const load = vi.spyOn(storage, 'load');
  if (reason === 'wrong-session') load.mockResolvedValue([message(1), { ...secret, sessionId: 'another' }]);
  if (reason === 'duplicate-id') load.mockResolvedValue([message(1), { ...secret, id: message(1).id }]);
  if (reason === 'gap') load.mockResolvedValue([message(1), { ...secret, seq: 3 }]);
  if (reason === 'load-failure') load.mockRejectedValue(new TypeError('do-not-send'));
  const { url } = await open(storage);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    const frame = await stream.next();
    assert.equal(frame.type, 'resync');
    assert.doesNotMatch(frame.data, /do-not-send/u);
  } finally {
    await stream.close();
  }
});

test.each(['rollback', 'reset', 'gap', 'no-seq'])('R16-5 正在直播的连接遭遇 %s 时明确要求替换旧历史', async reason => {
  const storage = new MemoryStorage();
  await storage.save('s', old);
  const { url, hub } = await open(storage);
  const stream = await frames(url + '/events?view=snapshot');
  try {
    const first = await stream.next();
    assert.equal(first.type, 'snapshot');
    assert.deepEqual(JSON.parse(first.data).events, old);
    const { seq: _seq, ...legacy } = message(13);
    if (reason === 'rollback') hub.emit({ ...message(9, 'new'), type: 'rollback' });
    if (reason === 'reset') hub.historyChanged('s');
    if (reason === 'gap') hub.emit(message(15));
    if (reason === 'no-seq') hub.emit(legacy);
    const next = await stream.next();
    assert.equal(next.type, 'resync');
  } finally {
    await stream.close();
  }
});

test('R16-3 初始快照、补发、广播和 HTTP 状态只显示未决引用，不带恢复令牌', async () => {
  const storage = new MemoryStorage();
  const call: SessionEvent = { ...message(1), type: 'tool_call', payload: { callId: 'r', name: 'write' } };
  const pending: SessionEvent = {
    ...message(2), type: 'turn_interrupted', payload: {
      pendingRequests: [{ requestId: 'r', kind: 'approval', toolName: 'write', resumeToken: 'private-token' }],
      state: 'private-context',
    },
  };
  await storage.save('s', [call, pending]);
  const { hub, url } = await open(storage);
  const stream = await frames(url + '/events?from=1');
  try {
    const snapshot = await stream.next();
    const view = JSON.parse(snapshot.data);
    assert.deepEqual(view.pending, [{ requestId: 'r', callId: 'r', status: 'waiting', toolName: 'write', kind: 'approval' }]);
    const replayed = await stream.next();
    assert.equal(replayed.type, 'turn_interrupted');
    const state = await (await fetch(url + '/state')).text();
    hub.emit({ ...pending, seq: 3, id: 'live' });
    const live = await stream.next();
    assert.equal(live.type, 'turn_interrupted');
    for (const raw of [state, snapshot.data, replayed.data, live.data, JSON.stringify(hub.eventsOf('s'))]) {
      assert.doesNotMatch(raw, /private-token|private-context|resumeToken/u);
    }
    assert.deepEqual(await storage.load('s'), [call, pending]);
  } finally {
    await stream.close();
  }
});

test.each(['overlap', 'overflow', 'rollback'])('R16-5 读取时发生 %s，按事件去重或要求重建并撤销订阅', async scenario => {
  const storage = new MemoryStorage();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(storage, 'load').mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [message(1), message(2)];
  });
  const { hub, url } = await open(storage);
  const unsubscribe = vi.fn();
  const subscribe = hub.subscribe.bind(hub);
  vi.spyOn(hub, 'subscribe').mockImplementation((id, listener) => {
    const stop = subscribe(id, listener);
    return () => { stop(); unsubscribe(); };
  });
  const stream = await frames(url + '/events?from=2');
  try {
    await started.promise;
    if (scenario === 'overlap') {
      hub.emit(message(2));
      hub.emit(message(3));
    } else if (scenario === 'overflow') {
      for (let i = 0; i <= 10_000; i++) hub.emit(message(i + 3));
    } else {
      hub.emit({ ...message(1, 'replacement'), type: 'rollback', payload: { eventCount: 0 } });
    }
    release.resolve();
    const first = await stream.next();
    if (scenario === 'overlap') {
      assert.equal(first.type, 'snapshot');
      const ids = JSON.parse(first.data).events.map((event: SessionEvent) => event.id);
      assert.equal(ids.filter((id: string) => id === 'old-2').length, 1);
      hub.emit(message(4));
      assert.equal((await stream.next()).id, '3');
      assert.equal((await stream.next()).id, '4');
    } else {
      assert.equal(first.type, 'resync');
      assert.doesNotMatch(first.data, /old-2/u);
    }
  } finally {
    release.resolve();
    await stream.close();
  }
  await vi.waitFor(() => assert.equal(unsubscribe.mock.calls.length, 1));
});

test('R16-5 旧存档没有序号，数字游标也不能丢弃旧事件', async () => {
  const storage = new MemoryStorage();
  const { seq: _seq, ...legacy } = message(1);
  await storage.save('s', [legacy]);
  const { url } = await open(storage);
  const stream = await frames(url + '/events?from=11');
  try {
    const snapshot = await stream.next();
    assert.equal(snapshot.type, 'snapshot');
    assert.deepEqual(JSON.parse(snapshot.data).events, [legacy]);
  } finally {
    await stream.close();
  }
});
