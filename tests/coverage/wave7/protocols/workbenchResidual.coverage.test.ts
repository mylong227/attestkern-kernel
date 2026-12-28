/**
 * wave7 / cov-x：工作台 HTTP 服务端残余分支（SSE 收发/收尾）。
 *
 * 不监听真实端口的部分用**注入响应对象**驱动私有 `handleEvents`：心跳、慢客户端背压、
 * 回放失败三条路径都只在 socket 层可观测；临时数据一律内存后端。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { EventEmitter } from 'node:events';
import { httpProbe } from '../../../fixtures/httpServerProbe.ts';
vi.mock('node:http', async () => (await import('../../../fixtures/httpServerProbe.ts')).httpProbe.module);
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { WorkbenchHub } from '../../../../src/kernel/workbench/workbenchHub.ts';
import { WorkbenchServer } from '../../../../src/kernel/workbench/workbenchServer.ts';

const eventOf = (id: string, seq: number, sessionId = 'sess-cov-x'): SessionEvent => ({
  id,
  seq,
  sessionId,
  timestamp: '2026-12-06T00:00:00Z',
  type: 'user',
  payload: { content: id },
});

/** 内存版 SSE 响应：记录写入、可配置背压、可触发 close。 */
class FakeSseResponse extends EventEmitter {
  public readonly writes: string[] = [];
  public writableEnded = false;
  public destroyed = false;
  public headersSent = false;
  /** `write()` 的返回值（false = 内核缓冲已满）。 */
  public acceptWrites = true;
  /** 伪装的待发字节数（背压判据）。 */
  public backlogBytes = 0;

  public writeHead(): void {
    this.headersSent = true;
  }

  public write(chunk: string): boolean {
    this.writes.push(chunk);
    return this.acceptWrites;
  }

  public end(): void {
    this.writableEnded = true;
  }


  public get writableLength(): number {
    return this.backlogBytes;
  }

  /** 模拟客户端断开。 */
  public emitClose(): void {
    this.emit('close');
  }
}

const subscribe = (response: FakeSseResponse): void => {
  httpProbe.server.emit('request', {
    method: 'GET', url: '/api/sessions/sess-cov-x/events', headers: { host: '127.0.0.1' },
  }, response);
};

const serverOf = (): WorkbenchServer =>
  WorkbenchServer.create({
    storage: new MemoryStorage(),
    hub: new WorkbenchHub(),
    http: { host: '127.0.0.1', port: 0 },
  });

test('WorkbenchServer.listen：底层地址异常时拒绝而不是返回假端口', async () => {
  const server = serverOf();
  const http = httpProbe.server;
  const original = http.address.bind(http);
  http.address = () => null;
  try {
    await assert.rejects(server.listen(), /监听地址异常/u);
  } finally {
    http.address = original;
    await server.close();
  }
});

test('SSE：慢客户端缓冲超限即断开（回收写入回调）', async () => {
  const storage = new MemoryStorage();
  await storage.save('sess-cov-x', [eventOf('e1', 1)]);
  const server = WorkbenchServer.create({
    storage,
    hub: new WorkbenchHub(),
    http: { host: '127.0.0.1', port: 0 },
  });
  const response = new FakeSseResponse();
  response.acceptWrites = false;
  response.backlogBytes = 9 * 1024 * 1024;
  subscribe(response);
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  assert.equal(response.writableEnded, true);
  response.emitClose();
  await server.close();
});

test('SSE：心跳定时器写注释帧；客户端断开后停止', async () => {
  const server = serverOf();
  const response = new FakeSseResponse();
  vi.useFakeTimers();
  try {
    subscribe(response);
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(15_000);
    assert.ok(response.writes.some((chunk) => chunk.includes(': ping')));
    response.emitClose();
    const before = response.writes.length;
    vi.advanceTimersByTime(30_000);
    assert.equal(response.writes.length, before);
  } finally {
    vi.useRealTimers();
    await server.close();
  }
});

test('SSE：回放读取抛错时收尾，不悬挂连接', async () => {
  const brokenHub = new WorkbenchHub();
  vi.spyOn(brokenHub, 'eventsOf').mockImplementation(() => { throw new Error('hub-boom'); });
  const server = WorkbenchServer.create({
    storage: new MemoryStorage(),
    hub: brokenHub,
    http: { host: '127.0.0.1', port: 0 },
  });
  const response = new FakeSseResponse();
  subscribe(response);
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  assert.equal(response.writableEnded, true);
  response.emitClose();
  await server.close();
});
