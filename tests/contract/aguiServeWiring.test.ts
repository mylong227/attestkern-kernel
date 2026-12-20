/**
 * AG-UI 子路径契约判据（2026-11-08 闭环）。
 *
 * 背景：`src/protocols/agui` 整棵树此前从全部显式入口不可达（8 文件 / 约 1.65K 行），
 * 且只有事件映射器被间接引用。本判据锁三件事：
 *  1. `./agui` 入口真实可用（不是内部桶）；
 *  2. HTTP/SSE 端点走真实监听 + 真实 fetch，RUN_STARTED → 文本事件 → RUN_FINISHED；
 *  3. 鉴权/回环纪律不被绕过（无令牌 401；非回环绑定无令牌拒绝启动）。
 */
import { testHost } from '../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AgUiHttpServer } from '../../src/agui.ts';
import type { AgUiAgentRunner, AgUiEvent } from '../../src/agui.ts';
import type { SessionEvent } from '../../src/contracts/public.ts';

/** 构造一条助手会话事件（测试夹具，不落盘）。 */
const assistantEvent = (text: string): SessionEvent => ({
  id: 'evt-1',
  type: 'assistant',
  sessionId: 'sess-agui',
  timestamp: new Date().toISOString(),
  seq: 1,
  payload: { content: text },
});

/** 假运行器：产出固定一条助手事件（不触达模型）。 */
const runner: AgUiAgentRunner = () => ({
  async *[Symbol.asyncIterator](): AsyncIterableIterator<SessionEvent> {
    yield assistantEvent('hello ag-ui');
  },
});

/** 解析 SSE 响应中的 `data:` 事件。 */
const parseEvents = (body: string): AgUiEvent[] =>
  body
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice('data: '.length)) as AgUiEvent);

test('[agui-entry] 健康检查免鉴权，且只回协议标识', async () => {
  const server = new AgUiHttpServer({ run: runner, token: 'secret' }, testHost);
  const port = await server.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/agui/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, protocol: 'ag-ui' });
  } finally {
    server.close();
  }
});

test('[agui-entry] 无令牌的 run 被 401 拒绝（不触达运行器）', async () => {
  let invoked = false;
  const guarded: AgUiAgentRunner = () => {
    invoked = true;
    return runner({}, new AbortController().signal);
  };
  const server = new AgUiHttpServer({ run: guarded, token: 'secret' }, testHost);
  const port = await server.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/agui/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: 't', messages: [] }),
    });
    assert.equal(response.status, 401);
    assert.equal(invoked, false, '鉴权失败不得触达运行器');
  } finally {
    server.close();
  }
});

test('[agui-entry] 带令牌的 run 经真实 HTTP/SSE 返回完整事件序列', async () => {
  const server = new AgUiHttpServer({ run: runner, token: 'secret' }, testHost);
  const port = await server.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/agui/run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer secret',
      },
      body: JSON.stringify({ threadId: 'thread-1', runId: 'run-1', messages: [] }),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/u);
    const events = parseEvents(await response.text());
    assert.equal(events[0]?.type, 'RUN_STARTED');
    assert.ok(
      events.some((event) => event.type === 'TEXT_MESSAGE_CONTENT' && event.delta === 'hello ag-ui'),
      `缺少文本增量事件：${events.map((event) => event.type).join(',')}`,
    );
    assert.equal(events.at(-1)?.type, 'RUN_FINISHED');
  } finally {
    server.close();
  }
});

test('[agui-entry] 非回环绑定且未配令牌时拒绝启动（fail-closed）', async () => {
  const server = new AgUiHttpServer({ run: runner, host: '0.0.0.0', token: '' }, testHost);
  await assert.rejects(async () => await server.listen(0), /令牌|token|回环/iu);
});

test('[agui-entry] 未知路径 404，不落到运行器', async () => {
  const server = new AgUiHttpServer({ run: runner, token: 'secret' }, testHost);
  const port = await server.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/agui/nope`);
    assert.equal(response.status, 404);
  } finally {
    server.close();
  }
});
