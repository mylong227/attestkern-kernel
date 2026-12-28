/**
 * 覆盖率收口（attestkern-400a / protocols）：`AgUiHttpServer` 剩余分支。
 *
 * 覆盖点（对应 `aguiHttpServer.ts` 的缺口行）：
 *  - 非回环且未配 authorize 时 listen fail-closed；
 *  - 缺 `runId` / 非数组 `messages` 时生成/回落的输入归一化；
 *  - 请求体超限 413 后的迟到 data 分片（`settled` 早返回）。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { describe, test, vi } from 'vitest';
import { setImmediate } from 'node:timers/promises';
import { httpProbe } from '../../../fixtures/httpServerProbe.ts';
vi.mock('node:http', async () => (await import('../../../fixtures/httpServerProbe.ts')).httpProbe.module);

import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AgUiAgentRunner } from '../../../../src/protocols/agui/aguiProtocol/agUiAgentRunner.ts';
import type { AgUiEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiEvent.ts';
import { AgUiHttpServer } from '../../../../src/protocols/agui/aguiHttpServer.ts';
import { AgUiEventStream } from '../../../../src/protocols/agui/aguiEventStream.ts';

const FIXED_TS = '2026-12-06T00:00:00.000Z';

test('上游流抛出字符串时，区分取消与运行失败并保留消息', async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const source = {
      async *[Symbol.asyncIterator](): AsyncIterableIterator<SessionEvent> {
        yield { ...assistantEvent(), type: 'tool_call', payload: { callId: 'c', name: 'lookup', args: {} } };
        if (cancel) controller.abort();
        throw 'stream stopped';
      },
    };
    const stream = new AgUiEventStream({ threadId: 't', runId: 'r' });
    const events: AgUiEvent[] = [];
    for await (const event of stream.run(source, controller.signal)) events.push(event);
    const last = events.at(-1);
    assert.ok(events.some((event) => event.type === 'ACTIVITY_SNAPSHOT'));
    assert.equal(last?.type, 'RUN_ERROR');
    assert.equal(last?.code, cancel ? 'CANCELLED' : 'RUN_ERROR');
    assert.equal(last?.message, 'stream stopped');
  }
});

/** 固定运行器：产出给定会话事件。 */
const runnerOf = (events: readonly SessionEvent[]): AgUiAgentRunner => () => ({
  async *[Symbol.asyncIterator](): AsyncIterableIterator<SessionEvent> {
    for (const event of events) yield event;
  },
});

const assistantEvent = (): SessionEvent => ({
  id: 'evt-attestkern-400a',
  type: 'assistant',
  sessionId: 'sess-attestkern-400a',
  timestamp: FIXED_TS,
  seq: 1,
  payload: { content: 'hi' },
});

/** 解析 SSE 响应中的 `data:` 事件。 */
const parseEvents = (body: string): AgUiEvent[] =>
  body
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice('data: '.length)) as AgUiEvent);

/** 原始 TCP 请求：把请求体拆成两次写，制造「超限后迟到的 data 分片」。 */
const rawTwoChunkPost = (port: number, headers: string, first: string, second: string): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.write(headers);
      socket.write(first);
      setTimeout(() => {
        socket.write(second);
        socket.end();
      }, 30);
    });
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      text += chunk;
    });
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
    socket.setTimeout(2_000, () => {
      socket.destroy();
      resolve(text);
    });
  });

describe('AgUiHttpServer：监听守卫与输入归一化', () => {
  test('请求中断或报错后不接收半截输入，迟到数据不改变结果', async () => {
    const run = vi.fn(runnerOf([]));
    const server = new AgUiHttpServer({ run }, testHost);
    await server.listen(0);
    try {
      for (const reason of ['aborted', 'error']) {
        const request = Object.assign(new EventEmitter(), {
          method: 'POST', url: '/agui/run', headers: { host: '127.0.0.1' },
        });
        const response = Object.assign(new EventEmitter(), { writeHead: vi.fn(), end: vi.fn() });
        httpProbe.server.emit('request', request, response);
        assert.ok(request.listenerCount('data') > 0);
        request.emit('data', Buffer.from('{"threadId":'));
        request.emit(reason, new Error('client gone'));
        request.emit('data', Buffer.from('"late"}'));
        request.emit('end');
        request.emit('close');
        await setImmediate();
        assert.equal(run.mock.calls.length, 0);
        assert.equal(response.writeHead.mock.calls.length, 0);
      }
    } finally {
      server.close();
    }
  });

  test('非回环且无 authorize：拒绝启动', async () => {
    const server = new AgUiHttpServer({ run: runnerOf([]), host: '0.0.0.0' }, testHost);
    await assert.rejects(() => server.listen(0), /非回环 AG-UI 服务需要配置 authorize/u);
    server.close();
  });

  test('缺 runId / messages 非数组：回落到生成的 id 与 undefined 消息', async () => {
    const server = new AgUiHttpServer({ run: runnerOf([assistantEvent()]) }, testHost);
    const port = await server.listen(0);
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}/agui/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ threadId: 'thread-attestkern-400a', messages: 'not-an-array' }),
      });
      assert.equal(response.status, 200);
      const events = parseEvents(await response.text());
      const started = events.find((event) => event.type === 'RUN_STARTED');
      assert.ok(started !== undefined);
      const runId = (started as { runId?: string }).runId ?? '';
      assert.match(runId, /^run/u);

      const explicit = await fetch(`http://127.0.0.1:${String(port)}/agui`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          threadId: 'thread-attestkern-400a-2',
          runId: 'run-attestkern-400a-2',
          messages: [{ id: 'm1', role: 'user', content: 'hi' }],
        }),
      });
      assert.equal(explicit.status, 200);
      const explicitEvents = parseEvents(await explicit.text());
      const explicitStarted = explicitEvents.find((event) => event.type === 'RUN_STARTED');
      assert.equal((explicitStarted as { runId?: string } | undefined)?.runId, 'run-attestkern-400a-2');
    } finally {
      server.close();
    }
  });

  test('请求体超限：413 后迟到的 data 分片不再改写响应', async () => {
    const server = new AgUiHttpServer({ run: runnerOf([]), maxBodyBytes: 16 }, testHost);
    const port = await server.listen(0);
    try {
      const chunk = 'x'.repeat(24);
      const raw = await rawTwoChunkPost(
        port,
        `POST /agui/run HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\ncontent-type: application/json\r\ncontent-length: ${String(chunk.length * 2)}\r\nconnection: keep-alive\r\n\r\n`,
        chunk,
        chunk,
      );
      assert.match(raw, /HTTP\/1\.1 413/u);
      assert.match(raw, /body too large/u);
    } finally {
      server.close();
    }
  });
});
