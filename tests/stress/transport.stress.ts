/**
 * 压力测试：工作台传输面（并发 SSE / 状态投影 / 请求体边界）。
 *
 * 阈值取实测值的数倍；所有等待都有 deadline，所有服务器在 finally 关闭。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MemoryStorage, type SessionEvent } from '../../src/index.ts';
import { WorkbenchServer } from '../../src/workbench.ts';

const deadline = 15_000;

const eventOf = (seq: number, sessionId = 's'): SessionEvent => {
  return {
    id: `ev-${String(seq)}`,
    type: seq % 2 === 0 ? 'assistant' : 'user',
    sessionId,
    timestamp: '2026-11-06T00:00:00.000Z',
    seq,
    payload: { content: `msg-${String(seq)}` },
  };
}

/** 读取 SSE 直到收到 `want` 个 id 帧或超时。 */
const readFrames = async (
  url: string,
  want: number,
  timeoutMs: number,
): Promise<{ seqs: number[]; text: string }> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    while ((text.match(/^id:/gm) ?? []).length < want) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    void reader.cancel().catch(() => undefined);
    const seqs = [...text.matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1]));
    return { seqs, text };
  } finally {
    clearTimeout(timer);
  }
}

test('stress.workbench-sse：20 个并发 SSE 客户端各收全 100 条回放', async () => {
  const storage = new MemoryStorage();
  const events = Array.from({ length: 100 }, (_, index) => eventOf(index + 1));
  await storage.save('s', events);
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const url = `http://127.0.0.1:${String(address.port)}/api/sessions/s/events`;
    const results = await Promise.all(
      Array.from({ length: 20 }, () => readFrames(url, 100, deadline)),
    );
    for (const result of results) {
      assert.equal(result.seqs.length, 100);
      assert.equal(result.seqs[0], 1);
      assert.equal(result.seqs.at(-1), 100);
    }
    const started = Date.now();
    await server.close();
    assert.ok(Date.now() - started < 5_000, 'close() 不应被 20 个 SSE 连接挂住');
  } finally {
    await server.close().catch(() => undefined);
  }
});

test('stress.workbench-state：100 次投影快照全部成功且含消息', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', Array.from({ length: 50 }, (_, index) => eventOf(index + 1)));
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const url = `http://127.0.0.1:${String(address.port)}/api/sessions/s/state`;
    const started = Date.now();
    const responses = await Promise.all(
      Array.from({ length: 100 }, async () => {
        const response = await fetch(url);
        return { status: response.status, body: (await response.json()) as { messages?: unknown[] } };
      }),
    );
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(Array.isArray(response.body.messages), true);
    }
    assert.ok(Date.now() - started < 10_000);
  } finally {
    await server.close();
  }
});

test('stress.workbench-body-limit：1 MiB 边界（恰好接受 / 多 1 字节 413）', async () => {
  const server = WorkbenchServer.create({
    storage: new MemoryStorage(),
    http: { host: '127.0.0.1', port: 0 },
  });
  const address = await server.listen();
  try {
    const url = `http://127.0.0.1:${String(address.port)}/api/sessions/s/answers`;
    // 构造恰好 1,048,576 字节的 JSON body。
    const prefix = '{"answers":[],"pad":"';
    const suffix = '"}';
    const body = `${prefix}${'x'.repeat(1_048_576 - prefix.length - suffix.length)}${suffix}`;
    assert.equal(Buffer.byteLength(body), 1_048_576);
    const accepted = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.notEqual(accepted.status, 413, '恰好 1 MiB 不应 413');
    const over = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: `${'x'.repeat(1_048_577)}`,
    });
    assert.equal(over.status, 413);
  } finally {
    await server.close();
  }
});
