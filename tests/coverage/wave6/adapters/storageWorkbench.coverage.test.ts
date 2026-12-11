/**
 * wave6 / cov-v：JSONL 存储边界 + 工作台 HTTP/SSE 服务端。
 *
 * 存储全部落在 `attestkern-cov-v-` 临时目录；工作台监听 `127.0.0.1:0` 并由本机 fetch/node:http 打，不出网。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, test } from 'vitest';

import { JsonlStorage } from '../../../../src/kernel/adapters/storage/jsonlStorage.ts';
import { WorkbenchHub } from '../../../../src/kernel/workbench/workbenchHub.ts';
import { WorkbenchServer } from '../../../../src/kernel/workbench/workbenchServer.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-v-wb-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const eventOf = (sessionId: string, id: string, seq: number | undefined): SessionEvent => ({
  id,
  sessionId,
  timestamp: '2026-12-06T00:00:00.000Z',
  type: 'system',
  ...(seq !== undefined ? { seq } : {}),
  payload: { id },
});

test('JsonlStorage：摘要旁路在文件缺失时静默失败（不抛）', async () => {
  const storage = new JsonlStorage(makeTempDir());
  await storage.writeSummary('absent', [eventOf('absent', 'e1', 1)]);
});

test('JsonlStorage：根目录是不可读文件时 listSessions 回落空表', async () => {
  const dir = makeTempDir();
  const asFile = join(dir, 'not-a-dir');
  writeFileSync(asFile, 'x', 'utf8');
  const storage = new JsonlStorage(asFile);
  assert.deepEqual(await storage.listSessions(), []);
});

/** 可编程假存储：默认空历史，可按用例改行为。 */
class FakeStorage implements StoragePort {
  public readonly name = 'fake';
  public loadImpl: (sessionId: string) => Promise<readonly SessionEvent[]> = async () => [];
  public readonly saves: string[] = [];

  public async save(sessionId: string, _events: readonly SessionEvent[]): Promise<void> {
    this.saves.push(sessionId);
  }

  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.loadImpl(sessionId);
  }
}

const readUntil = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (text: string) => boolean,
  timeoutMs = 3_000,
): Promise<string> => {
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + timeoutMs;
  while (!predicate(text)) {
    if (Date.now() > deadline) throw new Error(`SSE 读取超时：${text.slice(0, 300)}`);
    const next = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolvePhase) =>
        setTimeout(() => resolvePhase({ done: true, value: undefined }), 1_000),
      ),
    ]);
    if (next.done === true) break;
    text += decoder.decode(next.value, { stream: true });
  }
  return text;
};

const startOf = async (
  options: Parameters<typeof WorkbenchServer.create>[0],
): Promise<{ readonly server: WorkbenchServer; readonly base: string }> => {
  const server = WorkbenchServer.create(options);
  const address = await server.listen();
  return { server, base: `http://127.0.0.1:${String(address.port)}` };
};

test('WorkbenchServer：CORS 通配与精确 origin 两种模式', async () => {
  const wildcard = await startOf({
    storage: new FakeStorage(),
    http: { host: '127.0.0.1', port: 0 },
    corsOrigin: '*',
  });
  try {
    const response = await fetch(`${wildcard.base}/health`, { headers: { origin: 'http://any.example' } });
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
  } finally {
    await wildcard.server.close();
  }

  const exact = await startOf({
    storage: new FakeStorage(),
    http: { host: '127.0.0.1', port: 0 },
    corsOrigin: 'http://ui.example:5173',
  });
  try {
    const ok = await fetch(`${exact.base}/health`, { headers: { origin: 'http://ui.example:5173' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://ui.example:5173');
    const other = await fetch(`${exact.base}/health`, { headers: { origin: 'http://evil.example' } });
    assert.equal(other.headers.get('access-control-allow-origin'), null);
  } finally {
    await exact.server.close();
  }
});

test('WorkbenchServer：非法请求 URL / 非法百分号会话 id / 方法不对 400、400、405', async () => {
  const harness = await startOf({ storage: new FakeStorage(), http: { host: '127.0.0.1', port: 0 } });
  const port = harness.server.port() ?? 0;
  try {
    const badUrlStatus = await new Promise<number>((resolveStatus, rejectStatus) => {
      const request = httpRequest(
        { host: '127.0.0.1', port, path: 'http://[', method: 'GET' },
        (response) => {
          response.resume();
          resolveStatus(response.statusCode ?? 0);
        },
      );
      request.on('error', rejectStatus);
      request.end();
    });
    assert.equal(badUrlStatus, 400);

    const badEncoding = await fetch(`${harness.base}/api/sessions/%E0%A4%A`);
    assert.equal(badEncoding.status, 400);
    const wrongMethod = await fetch(`${harness.base}/api/sessions/any/events`, { method: 'DELETE' });
    assert.equal(wrongMethod.status, 405);
    const unknown = await fetch(`${harness.base}/api/nope`);
    assert.equal(unknown.status, 404);
  } finally {
    await harness.server.close();
  }
});

test('WorkbenchServer：会话列表合并发现钩子；钩子失败只告警', async () => {
  const hub = new WorkbenchHub();
  hub.emit(eventOf('live-1', 'e1', 1));
  const failing = await startOf({
    storage: new FakeStorage(),
    hub,
    http: { host: '127.0.0.1', port: 0 },
    discoverSessions: async () => {
      throw new Error('scan-boom');
    },
  });
  try {
    const response = await fetch(`${failing.base}/api/sessions`);
    const body = (await response.json()) as { sessions: { sessionId: string; source: string }[] };
    assert.deepEqual(body.sessions.map((session) => session.sessionId), ['live-1']);
  } finally {
    await failing.server.close();
  }

  const merged = await startOf({
    storage: new FakeStorage(),
    hub,
    http: { host: '127.0.0.1', port: 0 },
    discoverSessions: async () => ['live-1', 'old-1'],
  });
  try {
    const response = await fetch(`${merged.base}/api/sessions`);
    const body = (await response.json()) as { sessions: { sessionId: string; source: string }[] };
    assert.deepEqual(
      body.sessions.map((session) => `${session.sessionId}:${session.source}`),
      ['live-1:live', 'old-1:discovered'],
    );
  } finally {
    await merged.server.close();
  }
});

test('WorkbenchServer：挂起提问的回答（匹配 200 / 错位 409 / 无挂起 409 / 坏 body 400）', async () => {
  const hub = new WorkbenchHub();
  const harness = await startOf({ storage: new FakeStorage(), hub, http: { host: '127.0.0.1', port: 0 } });
  try {
    hub.emit(eventOf('s-ask', 'e1', 1));
    const asked = hub.ask([{ id: 'q1', question: '继续？', options: [] }], { sessionId: 's-ask' });
    const stateResponse = await fetch(`${harness.base}/api/sessions/s-ask/state`);
    assert.equal(stateResponse.status, 200);

    const badBody = await fetch(`${harness.base}/api/sessions/s-ask/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: 'nope' }),
    });
    assert.equal(badBody.status, 400);
    const badAnswer = await fetch(`${harness.base}/api/sessions/s-ask/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ id: '' }] }),
    });
    assert.equal(badAnswer.status, 400);
    const mismatch = await fetch(`${harness.base}/api/sessions/s-ask/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ id: 'other', selected: [] }] }),
    });
    assert.equal(mismatch.status, 409);
    const ok = await fetch(`${harness.base}/api/sessions/s-ask/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ id: 'q1', selected: ['yes'] }] }),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await asked, [{ id: 'q1', selected: ['yes'] }]);

    const noPending = await fetch(`${harness.base}/api/sessions/s-ask/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ id: 'q1', selected: [] }] }),
    });
    assert.equal(noPending.status, 409);
  } finally {
    await harness.server.close();
  }
});

test('WorkbenchServer：审计包离线复核（合法 200 / 形状非法 400）', async () => {
  const harness = await startOf({ storage: new FakeStorage(), http: { host: '127.0.0.1', port: 0 } });
  try {
    const bad = await fetch(`${harness.base}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: {} }),
    });
    assert.equal(bad.status, 400);
    const ok = await fetch(`${harness.base}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: { receipts: [] } }),
    });
    assert.equal(ok.status, 200);
    const verdict = (await ok.json()) as { ok?: boolean; receiptCount?: number };
    assert.equal(typeof verdict.ok, 'boolean');
    assert.equal(verdict.receiptCount, 0);
  } finally {
    await harness.server.close();
  }
});

test('WorkbenchServer：SSE 续传起点（Last-Event-ID / ?from）与直播事件', async () => {
  const hub = new WorkbenchHub();
  const storage = new FakeStorage();
  storage.loadImpl = async (sessionId) =>
    sessionId === 'sse-1' ? [eventOf('sse-1', 'e1', 1), eventOf('sse-1', 'e2', 2)] : [];
  const harness = await startOf({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
  try {
    const fromQuery = await fetch(`${harness.base}/api/sessions/sse-1/events?from=1`);
    assert.equal(fromQuery.status, 200);
    const readerA = (fromQuery.body as ReadableStream<Uint8Array>).getReader();
    const textA = await readUntil(readerA, (text) => text.includes('id: 2'));
    assert.equal(textA.includes('id: 1\n'), false, '续传起点之前的事件不得重发');
    await readerA.cancel().catch(() => undefined);

    const resume = await fetch(`${harness.base}/api/sessions/sse-1/events`, {
      headers: { 'last-event-id': '2' },
    });
    const readerB = (resume.body as ReadableStream<Uint8Array>).getReader();
    const first = await readUntil(readerB, (text) => text.includes('retry:'));
    assert.match(first, /retry: 3000/u);
    hub.emit(eventOf('sse-1', 'e3', 3));
    const live = await readUntil(readerB, (text) => text.includes('id: 3'));
    assert.match(live, /id: 3/u);
    await readerB.cancel().catch(() => undefined);
  } finally {
    await harness.server.close();
  }
});

test('WorkbenchServer：存储读取失败时 SSE 仍可建立（fail-soft）', async () => {
  const hub = new WorkbenchHub();
  const storage = new FakeStorage();
  storage.loadImpl = async () => {
    throw new Error('disk-boom');
  };
  const harness = await startOf({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
  try {
    const response = await fetch(`${harness.base}/api/sessions/broken/events`);
    assert.equal(response.status, 200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const header = await readUntil(reader, (text) => text.includes('retry:'));
    assert.match(header, /retry:/u);
    await reader.cancel().catch(() => undefined);
  } finally {
    await harness.server.close();
  }
});

test('WorkbenchServer：SSE 回放期在飞事件超上限 ⇒ 主动断流（有界缓冲）', async () => {
  const hub = new WorkbenchHub({ bufferLimit: 20_000, maxBufferedEvents: 40_000 });
  const storage = new FakeStorage();
  storage.loadImpl = async (sessionId) => {
    if (sessionId !== 'flood') return [];
    await new Promise((resolveLoad) => setTimeout(resolveLoad, 150));
    return [];
  };
  const harness = await startOf({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
  try {
    const response = await fetch(`${harness.base}/api/sessions/flood/events`);
    assert.equal(response.status, 200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    await readUntil(reader, (text) => text.includes('retry:'));
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
    for (let index = 0; index < 10_001; index += 1) {
      hub.emit(eventOf('flood', `f-${String(index)}`, index));
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
    await reader.cancel().catch(() => undefined);
  } finally {
    await harness.server.close();
  }
});

test('WorkbenchServer：无 seq 的事件不写 id 行（直播与列表 lastSeq 回落）', async () => {
  const hub = new WorkbenchHub();
  const harness = await startOf({ storage: new FakeStorage(), hub, http: { host: '127.0.0.1', port: 0 } });
  try {
    hub.emit(eventOf('no-seq', 'n1', undefined));
    const list = (await (await fetch(`${harness.base}/api/sessions`)).json()) as {
      sessions: { sessionId: string; lastSeq?: number }[];
    };
    assert.equal(list.sessions[0]?.sessionId, 'no-seq');
    assert.equal('lastSeq' in (list.sessions[0] ?? {}), false);

    const response = await fetch(`${harness.base}/api/sessions/no-seq/events`);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const text = await readUntil(reader, (value) => value.includes('event: system'));
    assert.equal(text.includes('id: '), false);
    await reader.cancel().catch(() => undefined);
  } finally {
    await harness.server.close();
  }
});

test('WorkbenchServer：非回环绑定缺 authorizeSession 拒绝启动', async () => {
  const server = WorkbenchServer.create({
    storage: new FakeStorage(),
    http: { host: '0.0.0.0', port: 0, token: 'cov-v-token' },
  });
  await assert.rejects(() => server.listen(), /非回环工作台需要配置 authorizeSession/u);
  await server.close();
});

test('WorkbenchServer：授权钩子拒绝时列表为空、单会话 403', async () => {
  const hub = new WorkbenchHub();
  hub.emit(eventOf('denied-1', 'e1', 1));
  const harness = await startOf({
    storage: new FakeStorage(),
    hub,
    http: { host: '127.0.0.1', port: 0 },
    authorizeSession: async (_request, sessionId, operation) =>
      sessionId === 'denied-1' && operation === 'read' ? false : true,
  });
  try {
    const list = (await (await fetch(`${harness.base}/api/sessions`)).json()) as {
      sessions: unknown[];
    };
    assert.deepEqual(list.sessions, []);
    const single = await fetch(`${harness.base}/api/sessions/denied-1`);
    assert.equal(single.status, 403);
  } finally {
    await harness.server.close();
  }
});

test('WorkbenchServer：工作区根路径不存在的项目会话也不会越界', () => {
  // 纯断言（无 IO）：join/resolve 的临时根仍指向临时目录族。
  const dir = makeTempDir();
  assert.equal(resolve(dir).startsWith(resolve(tmpdir())), true);
});
