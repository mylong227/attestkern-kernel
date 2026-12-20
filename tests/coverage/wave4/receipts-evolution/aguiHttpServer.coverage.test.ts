/**
 * 覆盖补测：`src/protocols/agui/aguiHttpServer.ts`（AG-UI HTTP/SSE 端点）。
 *
 * 既有契约判据覆盖了健康检查 / 401 / 正常 SSE / 404；这里补的是 **HTTP 边缘语义**：
 *  - CORS 预检（回环 Origin 回显、非回环与非法 Origin 一律不回显）；
 *  - 请求体非法 JSON / 非对象 / 超限 413 / 读超时 408；
 *  - `authorize` 拒绝 403、抛错 500（顶层兜底不得炸进程）；
 *  - 运行器抛错 → SSE RUN_ERROR；初始 state → STATE_SNAPSHOT；
 *  - `listen` 端口占用报错、`close()` abort 在飞 run、客户端断开 abort；
 *  - 慢客户端 SSE 积压超上限 ⇒ abort 并截断（不发 RUN_FINISHED）。
 *
 * 读超时用例按真实 30s 计时（常量不可注入），单独放宽该用例超时。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'vitest';

import { AgUiHttpServer } from '../../../../src/protocols/agui/aguiHttpServer.ts';
import type { AgUiAgentRunner } from '../../../../src/protocols/agui/aguiProtocol/agUiAgentRunner.ts';
import type { AgUiEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiEvent.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

const FIXED_TS = '2026-12-06T00:00:00.000Z';
const TOKEN = 'agui-secret';

/** 一条助手会话事件。 */
const assistantEvent = (text: string): SessionEvent => ({
  id: 'evt-1',
  type: 'assistant',
  sessionId: 'sess-agui',
  timestamp: FIXED_TS,
  seq: 1,
  payload: { content: text },
});

/** 固定运行器：产出给定事件。 */
const runnerOf = (events: readonly SessionEvent[]): AgUiAgentRunner => () => ({
  async *[Symbol.asyncIterator](): AsyncIterableIterator<SessionEvent> {
    for (const event of events) yield event;
  },
});

/** 解析 SSE 响应中的 `data:` 事件。 */
const parseEvents = (body: string): AgUiEvent[] =>
  body
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice('data: '.length)) as AgUiEvent);

/** 起一个服务并在结束后关闭。 */
const withServer = async <T>(
  options: ConstructorParameters<typeof AgUiHttpServer>[0],
  probe: (port: number) => Promise<T>,
): Promise<T> => {
  const server = new AgUiHttpServer(options, testHost);
  const port = await server.listen(0);
  try {
    return await probe(port);
  } finally {
    server.close();
  }
};

/** POST 一次 run（带令牌）。 */
const postRun = async (
  port: number,
  body: string,
  extraHeaders: Record<string, string> = {},
): Promise<Response> =>
  await fetch(`http://127.0.0.1:${String(port)}/agui/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...extraHeaders },
    body,
  });

/** 轮询等待条件成立（默认 2s）。 */
const waitFor = async (predicate: () => boolean, timeoutMs = 2000): Promise<void> => {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('等待条件超时');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

test('CORS 预检：回环 Origin 回显，非回环/非法 Origin 一律不回显', async () => {
  await withServer({ run: runnerOf([]), token: TOKEN }, async (port) => {
    const loopbackOrigin = 'http://127.0.0.1:5173';
    const allowed = await fetch(`http://127.0.0.1:${String(port)}/agui/run`, {
      method: 'OPTIONS',
      headers: { origin: loopbackOrigin },
    });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('access-control-allow-origin'), loopbackOrigin);
    assert.match(allowed.headers.get('access-control-allow-methods') ?? '', /POST/u);
    assert.match(allowed.headers.get('access-control-allow-headers') ?? '', /authorization/u);

    const evil = await fetch(`http://127.0.0.1:${String(port)}/agui/run`, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(evil.status, 204);
    assert.equal(evil.headers.get('access-control-allow-origin'), null, '跨源页面不得读到 agent 输出');

    const malformed = await fetch(`http://127.0.0.1:${String(port)}/agui/run`, {
      method: 'OPTIONS',
      headers: { origin: 'not a url' },
    });
    assert.equal(malformed.status, 204);
    assert.equal(malformed.headers.get('access-control-allow-origin'), null);
  });
});

test('路由与方法：健康检查免鉴权、GET run 与未知路径 404', async () => {
  await withServer({ run: runnerOf([]), token: TOKEN }, async (port) => {
    const health = await fetch(`http://127.0.0.1:${String(port)}/agui/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, protocol: 'ag-ui' });

    const getRun = await fetch(`http://127.0.0.1:${String(port)}/agui/run`);
    assert.equal(getRun.status, 404, 'run 只接受 POST');

    const unknown = await fetch(`http://127.0.0.1:${String(port)}/agui/nope`, { method: 'POST' });
    assert.equal(unknown.status, 404);
  });
});

test('请求体：非法 JSON / 非对象 → 400；超过上限 → 413', async () => {
  await withServer({ run: runnerOf([]), token: TOKEN }, async (port) => {
    const broken = await postRun(port, 'not-json');
    assert.equal(broken.status, 400);
    assert.match(await broken.text(), /invalid body/u);

    const arrayBody = await postRun(port, '[1,2,3]');
    assert.equal(arrayBody.status, 400, 'body 必须是 JSON 对象');

    const scalarBody = await postRun(port, '42');
    assert.equal(scalarBody.status, 400);
  });

  await withServer({ run: runnerOf([]), token: TOKEN, maxBodyBytes: 8 }, async (port) => {
    const tooLarge = await postRun(port, JSON.stringify({ threadId: 't', pad: 'x'.repeat(100) }));
    assert.equal(tooLarge.status, 413);
    assert.match(await tooLarge.text(), /body too large/u);
  });
});

test('authorize：返回非 true → 403；抛错 → 500（顶层兜底把拒绝原因写回响应）', async () => {
  await withServer(
    {
      run: runnerOf([]),
      token: TOKEN,
      authorize: async () => false,
    },
    async (port) => {
      const forbidden = await postRun(port, JSON.stringify({ threadId: 't' }));
      assert.equal(forbidden.status, 403);
      assert.match(await forbidden.text(), /forbidden/u);
    },
  );

  await withServer(
    {
      run: runnerOf([]),
      token: TOKEN,
      authorize: async () => {
        throw new Error('boom');
      },
    },
    async (port) => {
      const failed = await postRun(port, JSON.stringify({ threadId: 't' }));
      assert.equal(failed.status, 500);
      assert.match(await failed.text(), /internal error: boom/u);
    },
  );
});

test('运行器抛错：HTTP 200 + SSE 以 RUN_ERROR 收尾（不炸进程）', async () => {
  const failing: AgUiAgentRunner = () => {
    throw new Error('runner boom');
  };
  await withServer({ run: failing, token: TOKEN }, async (port) => {
    const response = await postRun(port, JSON.stringify({ threadId: 't' }));
    assert.equal(response.status, 200);
    const events = parseEvents(await response.text());
    const last = events.at(-1);
    assert.equal(last?.type, 'RUN_ERROR');
    assert.equal(
      last !== undefined && 'message' in last ? last.message : undefined,
      'runner boom',
    );
  });
});

test('初始 state：对象下发 STATE_SNAPSHOT，缺省/非对象不下发', async () => {
  await withServer({ run: runnerOf([assistantEvent('hi')]), token: TOKEN }, async (port) => {
    const withState = parseEvents(
      await (
        await postRun(port, JSON.stringify({ threadId: 't', state: { tone: 'calm' } }))
      ).text(),
    );
    const snapshot = withState.find((event) => event.type === 'STATE_SNAPSHOT');
    assert.ok(snapshot !== undefined, `应下发 STATE_SNAPSHOT：${withState.map((e) => e.type).join(',')}`);
    assert.deepEqual('snapshot' in snapshot ? snapshot.snapshot : undefined, { tone: 'calm' });

    const withoutState = parseEvents(
      await (await postRun(port, JSON.stringify({ threadId: 't', state: 5 }))).text(),
    );
    assert.equal(
      withoutState.some((event) => event.type === 'STATE_SNAPSHOT'),
      false,
      '非对象 state 不得当作恢复快照下发',
    );
  });
});

test('threadId / runId 非字符串时生成标识（不把数字塞进协议字段）', async () => {
  await withServer({ run: runnerOf([]), token: TOKEN }, async (port) => {
    const events = parseEvents(
      await (
        await postRun(port, JSON.stringify({ threadId: 5, runId: 6, messages: 'not-array' }))
      ).text(),
    );
    const started = events[0];
    assert.equal(started?.type, 'RUN_STARTED');
    if (started !== undefined && started.type === 'RUN_STARTED') {
      assert.equal(typeof started.threadId, 'string');
      assert.equal(typeof started.runId, 'string');
      assert.notEqual(started.threadId, '5');
      assert.notEqual(started.runId, '6');
    }
    assert.equal(events.at(-1)?.type, 'RUN_FINISHED');
  });
});

test('listen：非零端口可用，端口被占用时 reject（不静默失败）', async () => {
  const first = new AgUiHttpServer({ run: runnerOf([]), token: TOKEN }, testHost);
  const port = await first.listen(0);
  try {
    const second = new AgUiHttpServer({ run: runnerOf([]), token: TOKEN }, testHost);
    await assert.rejects(async () => await second.listen(port), /EADDRINUSE|address already in use/u);
    second.close();
  } finally {
    first.close();
  }
});

test('close()：abort 全部在飞 run（已关闭 ⇒ 不再烧 token）', async () => {
  let aborted = false;
  const blocking: AgUiAgentRunner = (_input, signal) => ({
    async *[Symbol.asyncIterator](): AsyncIterableIterator<SessionEvent> {
      yield assistantEvent('first');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3000);
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      yield assistantEvent('second');
    },
  });

  const server = new AgUiHttpServer({ run: blocking, token: TOKEN }, testHost);
  const port = await server.listen(0);
  const pending = fetch(`http://127.0.0.1:${String(port)}/agui/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ threadId: 't' }),
  });
  const response = await pending;
  assert.equal(response.status, 200);
  server.close();
  await waitFor(() => aborted, 3000);
  assert.equal(aborted, true, 'close() 必须 abort 在飞 run');
  await response.text().catch(() => '');
});

test('客户端断开：响应 close 驱动 abort（不是白跑完整个回合）', async () => {
  let aborted = false;
  const blocking: AgUiAgentRunner = (_input, signal) => ({
    async *[Symbol.asyncIterator](): AsyncIterableIterator<SessionEvent> {
      yield assistantEvent('first');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3000);
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    },
  });
  const server = new AgUiHttpServer({ run: blocking, token: TOKEN }, testHost);
  const port = await server.listen(0);
  try {
    const body = JSON.stringify({ threadId: 't' });
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const client = net.connect(port, '127.0.0.1', () => {
        client.write(
          `POST /agui/run HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\n` +
            `content-type: application/json\r\ncontent-length: ${String(Buffer.byteLength(body))}\r\n` +
            `authorization: Bearer ${TOKEN}\r\nconnection: keep-alive\r\n\r\n${body}`,
        );
        resolve(client);
      });
      client.once('error', reject);
    });
    // 等首帧到达再断开，确保 run 已在飞。
    await new Promise<void>((resolve) => {
      socket.once('data', () => resolve());
      socket.resume();
    });
    socket.destroy();
    await waitFor(() => aborted, 3000);
    assert.equal(aborted, true, '客户端断开必须取消在飞 run');
  } finally {
    server.close();
  }
});

test('慢客户端 SSE 积压超上限：abort 并截断流（不发 RUN_FINISHED）', async () => {
  const big = 'x'.repeat(1024 * 1024);
  const events: SessionEvent[] = Array.from({ length: 30 }, (_unused, index) => ({
    ...assistantEvent(big),
    id: `evt-${String(index)}`,
    seq: index + 1,
  }));
  const server = new AgUiHttpServer({ run: runnerOf(events), token: TOKEN }, testHost);
  const port = await server.listen(0);
  try {
    const body = JSON.stringify({ threadId: 't' });
    const socket = net.connect(port, '127.0.0.1');
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    socket.write(
      `POST /agui/run HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\n` +
        `content-type: application/json\r\ncontent-length: ${String(Buffer.byteLength(body))}\r\n` +
        `authorization: Bearer ${TOKEN}\r\nconnection: keep-alive\r\n\r\n${body}`,
    );
    // 先不读（模拟慢客户端），让服务端写缓冲积压超过 8 MiB。
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.resume();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    socket.destroy();
    const bodyText = Buffer.concat(chunks).toString('utf8');
    assert.equal(
      bodyText.includes('RUN_FINISHED'),
      false,
      '积压超限后必须截断，不能把整轮 30 MiB 都缓冲进内存',
    );
  } finally {
    server.close();
  }
});

test('令牌取用：options.token 缺省回落 ATTESTKERN_SERVE_TOKEN（与主 serve 共用一把钥匙）', async () => {
  const previous = process.env['ATTESTKERN_SERVE_TOKEN'];
  process.env['ATTESTKERN_SERVE_TOKEN'] = 'env-token';
  try {
    await withServer({ run: runnerOf([]) }, async (port) => {
      const denied = await postRun(port, JSON.stringify({ threadId: 't' }));
      assert.equal(denied.status, 401);
      const allowed = await fetch(`http://127.0.0.1:${String(port)}/agui/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer env-token' },
        body: JSON.stringify({ threadId: 't' }),
      });
      assert.equal(allowed.status, 200, '环境变量里的令牌必须被接受');
      await allowed.text();
    });
  } finally {
    if (previous === undefined) {
      delete process.env['ATTESTKERN_SERVE_TOKEN'];
    } else {
      process.env['ATTESTKERN_SERVE_TOKEN'] = previous;
    }
  }
});

test('非回环 + 有 authorize 但无令牌：listen 仍 fail-closed 拒绝绑定', async () => {
  const previous = process.env['ATTESTKERN_SERVE_TOKEN'];
  delete process.env['ATTESTKERN_SERVE_TOKEN'];
  try {
    const server = new AgUiHttpServer({
      run: runnerOf([]),
      host: '0.0.0.0',
      authorize: async () => true,
    }, testHost);
    await assert.rejects(async () => await server.listen(0), /非回环|令牌|token/u);
    server.close();
  } finally {
    if (previous !== undefined) {
      process.env['ATTESTKERN_SERVE_TOKEN'] = previous;
    }
  }
});

test('非 Error 抛出：authorize / runner 抛字符串也按类型化响应收口', async () => {
  await withServer(
    {
      run: runnerOf([]),
      token: TOKEN,
      authorize: async () => {
        throw 'authorize-string';
      },
    },
    async (port) => {
      const failed = await postRun(port, JSON.stringify({ threadId: 't' }));
      assert.equal(failed.status, 500);
      assert.match(await failed.text(), /internal error: authorize-string/u);
    },
  );

  const stringThrower: AgUiAgentRunner = () => {
    throw 'runner-string';
  };
  await withServer({ run: stringThrower, token: TOKEN }, async (port) => {
    const events = parseEvents(await (await postRun(port, JSON.stringify({ threadId: 't' }))).text());
    const last = events.at(-1);
    assert.equal(last?.type, 'RUN_ERROR');
    assert.equal(last !== undefined && 'message' in last ? last.message : undefined, 'runner-string');
  });
});

test('读请求体超时：30s 内没有 body 结束 ⇒ 408 read timeout', { timeout: 60_000 }, async () => {
  const server = new AgUiHttpServer({ run: runnerOf([]), token: TOKEN }, testHost);
  const port = await server.listen(0);
  try {
    const socket = net.connect(port, '127.0.0.1');
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    // 声明 100 字节但只发 5 字节，且不发结束 —— 服务端必须自己超时。
    socket.write(
      `POST /agui/run HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\n` +
        `content-type: application/json\r\ncontent-length: 100\r\n` +
        `authorization: Bearer ${TOKEN}\r\nconnection: keep-alive\r\n\r\n{"a":`,
    );
    await waitFor(() => Buffer.concat(chunks).toString('utf8').includes('read timeout'), 45_000);
    assert.match(Buffer.concat(chunks).toString('utf8'), /^HTTP\/1\.1 408/u);
    socket.destroy();
  } finally {
    server.close();
  }
});
