/**
 * wave6 清扫 · 会话检索工具与 SDK RPC 客户端。
 *
 * - `MemorySearchTool`：空 query、存档回退（逐会话扫描 / 指定会话 / 读取失败跳过）、
 *   候选超限裁剪（> limit×4 时排序截断）、无 storage 与空词元早退；
 * - `SdkClient`：ready、请求-响应、RPC error、send 同步抛出、非有限 id 丢弃、订阅/关闭。
 *
 * 检索与 socket 全部为注入桩：不触网、不起子进程、不监听端口。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MemorySearchTool } from '../../../../src/kernel/adapters/tool/memory/memorySearchTool.ts';
import { SdkClient } from '../../../../src/kernel/rpc/sdkClient.ts';
import type { RetrievalHit } from '../../../../src/contracts/ports/retrieval/retrievalHit.ts';
import type { RetrievalPort } from '../../../../src/contracts/ports/retrieval/retrievalPort.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { SdkSocket } from '../../../../src/contracts/ports/server/sdkSocket.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

/** 工具调用。 */
const callOf = (args: Record<string, unknown>): ToolCall => ({
  id: 'c1',
  name: 'memory_search',
  arguments: args,
});

/** 工具上下文。 */
const contextOf = (): ToolContext => ({ sessionId: 's', workspaceRoot: process.cwd() });

/** 一句话事件。 */
const eventOf = (id: string, sessionId: string, seq: number, content: string): SessionEvent => ({
  id,
  type: 'user',
  sessionId,
  timestamp: '2026-11-08T12:00:00.000Z',
  seq,
  payload: { content } as SessionEvent['payload'],
});

/** 检索端口桩。 */
class RetrievalStub {
  public readonly calls: { readonly query: string; readonly limit: number; readonly session?: string }[] = [];

  public constructor(private readonly hits: readonly RetrievalHit[] = []) {}

  public search(query: string, limit: number, session?: string): readonly RetrievalHit[] {
    this.calls.push({ query, limit, ...(session !== undefined ? { session } : {}) });
    return this.hits;
  }
}

/** 存档桩。 */
class StorageStub {
  public readonly name = 'stub-storage';
  public readonly loads: string[] = [];

  public constructor(
    private readonly sessions: readonly string[],
    private readonly eventsBySession: Readonly<Record<string, readonly SessionEvent[]>>,
    private readonly failFor: ReadonlySet<string> = new Set(),
  ) {}

  public async listSessions(): Promise<readonly string[]> {
    return this.sessions;
  }

  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    this.loads.push(sessionId);
    if (this.failFor.has(sessionId)) throw new Error('storage down');
    return this.eventsBySession[sessionId] ?? [];
  }

  public async save(): Promise<void> {
    return undefined;
  }
}

test('MemorySearchTool：空 query 拒绝；无 storage 时直接用索引命中', async () => {
  const tool = new MemorySearchTool(new RetrievalStub() as unknown as RetrievalPort);
  const empty = await tool.handle(callOf({ query: '   ' }), contextOf());
  assert.equal(empty.ok, false);
  assert.match(empty.error ?? '', /query 不能为空/u);

  const hit: RetrievalHit = {
    doc: { id: 'e1', sessionId: 's', seq: 1, role: 'user', text: 'alpha', ts: '2026-01-01T00:00:00.000Z' },
    score: 1,
  };
  const withIndex = new MemorySearchTool(new RetrievalStub([hit]) as unknown as RetrievalPort);
  const result = await withIndex.handle(callOf({ query: 'alpha' }), contextOf());
  assert.equal(result.ok, true);
  assert.match(result.output ?? '', /"count": 1/u);
});

test('MemorySearchTool：存档回退逐会话扫描、读取失败跳过、候选超限裁剪', async () => {
  const events = Array.from({ length: 6 }, (_, index) =>
    eventOf(`e${String(index)}`, 's1', index + 1, `alpha beta ${String(index)}`),
  );
  const storage = new StorageStub(['bad', 's1'], { s1: events }, new Set(['bad']));
  const tool = new MemorySearchTool(
    new RetrievalStub() as unknown as RetrievalPort,
    storage as unknown as StoragePort,
  );
  const result = await tool.handle(callOf({ query: 'alpha', limit: 1 }), contextOf());
  assert.equal(result.ok, true);
  assert.deepEqual(storage.loads, ['bad', 's1'], '坏会话跳过，后续会话继续');
  const parsed = JSON.parse(result.output ?? '{}') as { count: number };
  assert.equal(parsed.count, 1, 'limit=1 只保留一条（>limit×4 时排序截断）');
});

test('MemorySearchTool：指定 session 只扫该会话；空词元查询早退', async () => {
  const events = [eventOf('e1', 's1', 1, 'alpha')];
  const storage = new StorageStub(['s1', 's2'], { s1: events, s2: [] });
  const tool = new MemorySearchTool(
    new RetrievalStub() as unknown as RetrievalPort,
    storage as unknown as StoragePort,
  );
  const scoped = await tool.handle(callOf({ query: 'alpha', session: 's2' }), contextOf());
  assert.equal(scoped.ok, true);
  assert.deepEqual(storage.loads, ['s2'], '指定会话不调 listSessions');

  storage.loads.length = 0;
  const punctuation = await tool.handle(callOf({ query: '!!!' }), contextOf());
  assert.equal(punctuation.ok, true);
  assert.deepEqual(storage.loads, [], '空词元早退，不扫存档');
});

/** 假 socket：记录回调并允许外部注入帧。 */
class FakeSocket {
  public readonly sent: string[] = [];
  public closed = false;
  public throwOnSend = false;

  private openHandler: (() => void) | undefined;
  private messageHandler: ((text: string) => void) | undefined;
  private closeHandler: (() => void) | undefined;
  private errorHandler: ((error: Error) => void) | undefined;

  public send(text: string): void {
    if (this.throwOnSend) throw new Error('socket closed');
    this.sent.push(text);
  }

  public close(): void {
    this.closed = true;
  }

  public onOpen(handler: () => void): void {
    this.openHandler = handler;
  }

  public onMessage(handler: (text: string) => void): void {
    this.messageHandler = handler;
  }

  public onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  public onError(handler: (error: Error) => void): void {
    this.errorHandler = handler;
  }

  public open(): void {
    this.openHandler?.();
  }

  public emit(text: string): void {
    this.messageHandler?.(text);
  }

  public fail(error: Error): void {
    this.errorHandler?.(error);
  }

  public closeFromPeer(): void {
    this.closeHandler?.();
  }
}

/** 建立已就绪客户端。 */
const clientOf = async (socket: FakeSocket): Promise<SdkClient> => {
  const client = new SdkClient({ socket: socket as unknown as SdkSocket });
  socket.open();
  await client.ready();
  return client;
};

/** 让出事件循环一拍（等 call 内的 await 推进到 send）。 */
const tick = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

test('SdkClient：请求-响应关联、RPC error 抛错、非有限 id 丢弃', async () => {
  const socket = new FakeSocket();
  const client = await clientOf(socket);
  const pending = client.call<{ ok: boolean }>('ping', { x: 1 });
  await tick();
  const frame = JSON.parse(socket.sent[0] ?? '{}') as { id: number };
  socket.emit(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { ok: true } }));
  assert.deepEqual(await pending, { ok: true });

  const failing = client.call('boom', {});
  await tick();
  const boomFrame = JSON.parse(socket.sent[1] ?? '{}') as { id: number };
  socket.emit(JSON.stringify({ jsonrpc: '2.0', id: boomFrame.id, error: { code: -32000, message: 'nope' } }));
  await assert.rejects(failing, /RPC 错误 -32000: nope/u);

  assert.doesNotThrow(() => socket.emit(JSON.stringify({ jsonrpc: '2.0', id: 'not-a-number', result: 1 })));
  assert.doesNotThrow(() => socket.emit('not json'));
});

test('SdkClient：send 同步抛出时挂起请求立即失败且不滞留', async () => {
  const socket = new FakeSocket();
  const client = await clientOf(socket);
  socket.throwOnSend = true;
  await assert.rejects(client.call('x', {}), /socket closed/u);

  socket.throwOnSend = false;
  const ok = client.call('y', {});
  await tick();
  const frame = JSON.parse(socket.sent[0] ?? '{}') as { id: number };
  socket.emit(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: 'fine' }));
  assert.equal(await ok, 'fine');
});

test('SdkClient：订阅/取消订阅、close 失败挂起请求并关闭 socket', async () => {
  const socket = new FakeSocket();
  const client = await clientOf(socket);
  const seen: Record<string, unknown>[] = [];
  const off = client.on('memory.changed', (params) => seen.push(params));
  socket.emit(JSON.stringify({ jsonrpc: '2.0', method: 'memory.changed', params: { a: 1 } }));
  socket.emit(JSON.stringify({ jsonrpc: '2.0', method: 'unknown.event', params: {} }));
  assert.deepEqual(seen, [{ a: 1 }]);
  off();
  socket.emit(JSON.stringify({ jsonrpc: '2.0', method: 'memory.changed', params: { a: 2 } }));
  assert.deepEqual(seen, [{ a: 1 }]);

  const hanging = client.call('never', {});
  await tick();
  client.close();
  await assert.rejects(hanging, /SDK 连接已关闭/u);
  assert.equal(socket.closed, true);
});

test('SdkClient：握手前 error/close 都会兑现 ready 失败（不永久挂起）', async () => {
  const socket = new FakeSocket();
  const client = new SdkClient({ socket: socket as unknown as SdkSocket });
  socket.fail(new Error('401 upgrade rejected'));
  await assert.rejects(client.ready(), /401/u);

  const socket2 = new FakeSocket();
  const client2 = new SdkClient({ socket: socket2 as unknown as SdkSocket });
  socket2.closeFromPeer();
  await assert.rejects(client2.ready(), /关闭/u);
});
