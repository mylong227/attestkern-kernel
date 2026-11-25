/**
 * 契约测试：工作台桥接端到端（m6-workbench-bridge）。
 *
 * 锁的是「UI 只做呈现」这个承诺的**服务器面**：
 *  - SSE 直播与历史回放：连上即收到完整流；`Last-Event-ID`（seq）断线续传只补后续；
 *  - state 投影：一次 GET 拿到可渲染的视图状态（含挂起提问）；
 *  - 提问桥闭环：hub.ask 挂起 → POST answers → ask() 的 await 以原答案 resolve（409 防重放）；
 *  - 审计端点：合法包 ok / 篡改包可检出（复核语义同 M5）；
 *  - 鉴权：令牌缺失 401；非回环绑定无令牌拒绝启动（fail-closed）。
 *
 * 只经公开子路径（`src/workbench.ts`）与公开入口导入。
 */
import assert from 'node:assert/strict';
import { request, type IncomingMessage } from 'node:http';
import { test } from 'vitest';

import type { SessionEvent } from '../../src/index.ts';
import { MemoryStorage } from '../../src/index.ts';
import { ReceiptChain } from '../../src/index.ts';
import {
  WorkbenchHub,
  WorkbenchServer,
} from '../../src/workbench.ts';

/** 逐帧读取 SSE（简化驱动：按帧数等待）。 */
const readFrames = async (
  url: string,
  frames: number,
  headers: Record<string, string> = {},
): Promise<{ events: readonly SessionEvent[]; reader: ReadableStreamDefaultReader<Uint8Array> }> => {
  const response = await fetch(url, { headers: { accept: 'text/event-stream', ...headers } });
  assert.equal(response.status, 200);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = '';
  while ((text.match(/^id:/gm) ?? []).length < frames) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  const events = text
    .split('\n\n')
    .filter((frame) => frame.startsWith('id:'))
    .map((frame) => {
      const dataLine = frame.split('\n').find((line) => line.startsWith('data:')) ?? '';
      return JSON.parse(dataLine.slice('data: '.length)) as SessionEvent;
    });
  void reader.cancel().catch(() => undefined);
  return { events, reader };
}

const userEvent = (seq: number, content: string, sessionId = 's1'): SessionEvent => ({
  id: `id-${String(seq)}`,
  type: 'user',
  sessionId,
  timestamp: `2026-11-04T00:00:${String(seq).padStart(2, '0')}Z`,
  seq,
  payload: { content },
});

test('SSE：连上即回放全部事件；Last-Event-ID 续传只补后续', async () => {
  const storage = new MemoryStorage();
  await storage.save('s1', [userEvent(1, '第一条'), userEvent(2, '第二条')]);
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    // 直播事件在回放后送达
    setTimeout(() => server.hub.emit(userEvent(3, '第三条（直播）')), 30);
    const full = await readFrames(`http://127.0.0.1:${String(address.port)}/api/sessions/s1/events`, 3);
    assert.equal(full.events.length, 3);
    assert.equal((full.events[2]?.payload as { content?: string }).content, '第三条（直播）');

    // 续传：Last-Event-ID: 1 → 只发 seq 2 与 3
    const resumed = await readFrames(
      `http://127.0.0.1:${String(address.port)}/api/sessions/s1/events`,
      2,
      { 'last-event-id': '1' },
    );
    assert.deepEqual(
      resumed.events.map((e) => e.seq),
      [2, 3],
      'Last-Event-ID 之前的事件不得重发',
    );
  } finally {
    await server.close();
  }
});

test('state 投影端点：一次 GET 拿到可渲染视图（消息 + 挂起提问）', async () => {
  const storage = new MemoryStorage();
  await storage.save('s1', [userEvent(1, '你好')]);
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    server.hub.emit({
      id: 'id-2',
      type: 'assistant',
      sessionId: 's1',
      timestamp: '2026-11-04T00:00:02Z',
      seq: 2,
      payload: { content: '答复' },
    });
    const pending = server.hub.ask([{ id: 'q1', question: '继续？' }], { sessionId: 's1' });
    const response = await fetch(`http://127.0.0.1:${String(address.port)}/api/sessions/s1/state`);
    const state = (await response.json()) as {
      messages: { role?: string; kind: string; content: string }[];
      pendingAsk?: { questions: { id: string }[] };
    };
    assert.deepEqual(
      state.messages.map((m) => m.content),
      ['你好', '答复'],
      'state = storage 历史 ∪ hub 直播（去重合并）',
    );
    assert.equal(state.pendingAsk?.questions[0]?.id, 'q1');
    server.hub.answer('s1', [{ id: 'q1', selected: ['是'] }]);
    await pending;
  } finally {
    await server.close();
  }
});

test('提问桥 HTTP 闭环：POST answers resolve ask()；重复回答 409', async () => {
  const storage = new MemoryStorage();
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const pending = server.hub.ask([{ id: 'q1', question: '走哪条路？' }], { sessionId: 's1' });
    const ok = await fetch(`http://127.0.0.1:${String(address.port)}/api/sessions/s1/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ id: 'q1', selected: ['北'] }] }),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await pending, [{ id: 'q1', selected: ['北'] }]);
    const replay = await fetch(`http://127.0.0.1:${String(address.port)}/api/sessions/s1/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [] }),
    });
    assert.equal(replay.status, 409, '已解决的提问不得被再次回答（防重放）');
  } finally {
    await server.close();
  }
});

test('审计端点：合法包 ok=true；篡改包可检出', async () => {
  const storage = new MemoryStorage();
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const chain = new ReceiptChain({ issuerId: 'wb-test' });
    await chain.append({ sessionId: 's', action: { kind: 'tool_call', toolName: 'probe', argsDigest: 'd1', ok: true } });
    await chain.append({ sessionId: 's', action: { kind: 'tool_call', toolName: 'probe', argsDigest: 'd2', ok: true } });
    const pack = { issuerId: 'wb-test', exportedAt: 'x', receipts: chain.export() };
    const okResponse = await fetch(`http://127.0.0.1:${String(address.port)}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack }),
    });
    assert.equal(((await okResponse.json()) as { ok: boolean }).ok, true);
    const forged = {
      ...pack,
      // 篡改**首条** payload：第 2 条的 previousReceiptHash 仍指向旧哈希 ⇒ CHAIN_BREAK 检出
      // （单条包改 payload 无后继可断，那是 m5-tamper-detect ① 的两条链场景）。
      receipts: pack.receipts.map((receipt, i) =>
        i === 0
          ? {
              ...receipt,
              payload: {
                ...receipt.payload,
                action: { kind: 'tool_call' as const, toolName: 'evil', argsDigest: 'x', ok: true },
              },
            }
          : receipt,
      ),
    };
    const badResponse = await fetch(`http://127.0.0.1:${String(address.port)}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: forged }),
    });
    const badVerdict = (await badResponse.json()) as { ok: boolean; problems: { code: string }[] };
    assert.equal(badVerdict.ok, false, '重算哈希会变——结构完整性必须检出');
    assert.ok(badVerdict.problems.length > 0);
  } finally {
    await server.close();
  }
});

test('鉴权：配令牌后无凭据 401、带 Bearer 200；非回环无令牌拒绝启动', async () => {
  const storage = new MemoryStorage();
  const server = WorkbenchServer.create({
    storage,
    http: { host: '127.0.0.1', port: 0, token: 'secret-token' },
  });
  const address = await server.listen();
  try {
    const denied = await fetch(`http://127.0.0.1:${String(address.port)}/api/sessions`);
    assert.equal(denied.status, 401);
    const allowed = await fetch(`http://127.0.0.1:${String(address.port)}/api/sessions`, {
      headers: { authorization: 'Bearer secret-token' },
    });
    assert.equal(allowed.status, 200);
    const health = await fetch(`http://127.0.0.1:${String(address.port)}/health`);
    assert.equal(health.status, 200, 'health 免鉴权（存活探针）');
  } finally {
    await server.close();
  }
  const strict = WorkbenchServer.create({ storage, http: { host: '0.0.0.0', port: 0 } });
  await assert.rejects(() => strict.listen(), /非回环绑定必须配令牌/);
});

test('会话列表：注册表按首见顺序返回 hub 所见会话', async () => {
  const storage = new MemoryStorage();
  const hub = new WorkbenchHub();
  const server = WorkbenchServer.create({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    hub.emit(userEvent(1, 'a', 'sess-b'));
    hub.emit(userEvent(1, 'a', 'sess-a'));
    const response = await fetch(`http://127.0.0.1:${String(address.port)}/api/sessions`);
    const body = (await response.json()) as { sessions: { sessionId: string; eventCount: number }[] };
    assert.deepEqual(body.sessions.map((s) => s.sessionId), ['sess-b', 'sess-a']);
    assert.equal(body.sessions[0]?.eventCount, 1);
  } finally {
    await server.close();
  }
});

test('加固：活跃 SSE 不挂死 close()——优雅结束长连接', async () => {
  const storage = new MemoryStorage();
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  // 打开 SSE 并**保持**（不 cancel——模拟真实 UI 常驻连接）。
  // 用原生 http.request 而非 fetch：端口 0 可能随机分到 Fetch 禁用端口（如 6000），
  // fetch 会直接抛 `bad port` 造成与业务无关的假红；原生 http 没有这份黑名单。
  const kept = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: '/api/sessions/s1/events',
        headers: { accept: 'text/event-stream' },
      },
      resolve,
    );
    req.once('error', reject);
    req.end();
  });
  assert.equal(kept.statusCode, 200);
  kept.resume();
  const outcome = await Promise.race([
    server.close().then(() => 'closed'),
    new Promise((r) => setTimeout(() => r('hung'), 2_000)),
  ]);
  kept.destroy();
  assert.equal(outcome, 'closed', '活跃 SSE 必须被优雅结束——close 挂死 = 上线必修');
});

test('加固：CORS——回环 origin 回显、预检 204 免鉴权、非回环 origin 不给头', async () => {
  const storage = new MemoryStorage();
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const base = `http://127.0.0.1:${String(address.port)}`;
    // 预检：浏览器不带凭据——必须免鉴权放行并回 CORS 方法/头
    const preflight = await fetch(`${base}/api/sessions/s1/answers`, {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    assert.ok((preflight.headers.get('access-control-allow-methods') ?? '').includes('POST'));
    // 实际请求：CORS 头回显
    const withOrigin = await fetch(`${base}/health`, { headers: { origin: 'http://localhost:5173' } });
    assert.equal(withOrigin.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    // 非回环 origin：不给 CORS 头（guard 也会拒）
    const evil = await fetch(`${base}/health`, { headers: { origin: 'http://evil.example' } });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
  } finally {
    await server.close();
  }
});

test('加固：?from= 首连接续传（EventSource 首连无法设 Last-Event-ID 头）', async () => {
  const storage = new MemoryStorage();
  await storage.save('s1', [userEvent(1, '一'), userEvent(2, '二'), userEvent(3, '三')]);
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const { events } = await readFrames(
      `http://127.0.0.1:${String(address.port)}/api/sessions/s1/events?from=2`,
      1,
    );
    assert.deepEqual(events.map((e) => e.seq), [3], '?from=2 只发 seq>2');
  } finally {
    await server.close();
  }
});

test('加固：请求体 1 MiB 上限 413；坏 JSON 400；路径命中方法不对 405', async () => {
  const storage = new MemoryStorage();
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const base = `http://127.0.0.1:${String(address.port)}`;
    const huge = await fetch(`${base}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(1_048_576 + 1) }),
    });
    assert.equal(huge.status, 413);
    const bad = await fetch(`${base}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    });
    assert.equal(bad.status, 400);
    const wrongMethod = await fetch(`${base}/api/sessions/s1/state`, { method: 'POST' });
    assert.equal(wrongMethod.status, 405);
  } finally {
    await server.close();
  }
});

test('会话发现：discoverSessions 钩子并入手侧边栏数据（live ∪ 历史，去重）；钩子失败 fail-soft', async () => {
  const storage = new MemoryStorage();
  const hub = new WorkbenchHub();
  const server = WorkbenchServer.create({
    storage,
    hub,
    http: { host: '127.0.0.1', port: 0 },
    discoverSessions: async () => ['sess-b', 'past-1', 'past-2'],
  });
  const address = await server.listen();
  try {
    hub.emit(userEvent(1, 'a', 'sess-b')); // live 与 discovered 重叠 → 只出现一次
    const response = await fetch(`http://127.0.0.1:${String(address.port)}/api/sessions`);
    const body = (await response.json()) as {
      sessions: { sessionId: string; source: string; eventCount?: number }[];
    };
    assert.deepEqual(
      body.sessions.map((s) => [s.sessionId, s.source]),
      [
        ['sess-b', 'live'],
        ['past-1', 'discovered'],
        ['past-2', 'discovered'],
      ],
    );
  } finally {
    await server.close();
  }
  const failing = WorkbenchServer.create({
    storage,
    http: { host: '127.0.0.1', port: 0 },
    discoverSessions: async () => {
      throw new Error('扫描目录权限没了');
    },
  });
  const address2 = await failing.listen();
  try {
    const response = await fetch(`http://127.0.0.1:${String(address2.port)}/api/sessions`);
    const body = (await response.json()) as { sessions: unknown[] };
    assert.ok(Array.isArray(body.sessions), '发现钩子失败不得拖垮会话列表（fail-soft）');
  } finally {
    await failing.close();
  }
});
test('workbench hides and rejects sessions outside the host authorization policy', async () => {
  const storage = new MemoryStorage();
  const server = WorkbenchServer.create({
    storage,
    http: { host: '127.0.0.1', port: 0 },
    discoverSessions: async () => ['team-a', 'team-b'],
    authorizeSession: (_request, sessionId, operation) => sessionId === 'team-a' && operation === 'read',
  });
  const address = await server.listen();
  const base = new URL(address.url).origin;
  try {
    const response = await fetch(`${base}/api/sessions`);
    assert.deepEqual(await response.json(), {
      sessions: [{ sessionId: 'team-a', source: 'discovered' }],
    });
    assert.equal((await fetch(`${base}/api/sessions/team-b/state`)).status, 403);
    assert.equal((await fetch(`${base}/api/sessions/team-a/answers`, { method: 'POST' })).status, 403);
  } finally {
    await server.close();
  }
});
