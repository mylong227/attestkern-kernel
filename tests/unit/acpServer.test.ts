/**
 * ACP 服务端契约判据（2026-11-08 闭环）。
 *
 * 背景：`src/protocols/acp` 有 13 文件 / 约 2.8K 行，但全仓只有事件映射器被间接引用；
 * `AcpServer` / `AcpSessionLifecycle` / `AcpSessionRegistry` 没有专属判据。本文件用
 * 内存传输 + 假会话运行时锁住「初始化能力声明 → new → prompt → cancel → close」整链，
 * 并钉死**未声明的方法必须 method-not-found**（诚实边界：本端不实现 `session/delete`）。
 */
import { testHost } from '../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { RpcMessage } from '../../src/contracts/server/jsonRpc.ts';
import type {
  AcpRunResult,
  AcpSessionFactory,
  AcpSessionOptions,
  AcpSessionRuntime,
} from '../../src/protocols/acp/agentAcpSession.ts';
import type { AcpTransport } from '../../src/protocols/acp/acpStdioTransport.ts';
import { AcpServer } from '../../src/protocols/acp/acpServer.ts';

/** 内存 ACP 传输：记录出站、允许测试注入入站消息。 */
class FakeAcpTransport implements AcpTransport {
  /** 已发送消息。 */
  public readonly sent: RpcMessage[] = [];
  /** 入站回调。 */
  private listener: ((message: RpcMessage) => void) | undefined;
  /** 关闭回调。 */
  private readonly closeHandlers: (() => void)[] = [];

  /** @param message 出站消息。 */
  public send(message: RpcMessage): void {
    this.sent.push(message);
  }

  /** @param callback 入站回调。 */
  public onMessage(callback: (message: RpcMessage) => void): void {
    this.listener = callback;
  }

  /** @param callback 关闭回调。 */
  public onClose(callback: () => void): void {
    this.closeHandlers.push(callback);
  }

  /** 主动关闭（触发一次关闭回调）。 */
  public close(): void {
    for (const handler of this.closeHandlers) handler();
  }

  /**
   * 注入一条入站消息。
   * @param message 入站消息。
   */
  public emit(message: RpcMessage): void {
    this.listener?.(message);
  }

  /**
   * 取指定 id 的响应。
   * @param id 请求 id。
   * @returns 响应消息；未到达为 undefined。
   */
  public responseOf(id: number): RpcMessage | undefined {
    return this.sent.find((message) => !('method' in message) && message.id === id);
  }
}

/** 假会话运行时：记录调用，返回固定结果。 */
class FakeAcpRuntime implements AcpSessionRuntime {
  /** cancel 次数。 */
  public cancels = 0;
  /** dispose 次数。 */
  public disposes = 0;
  /** 收到的 prompt。 */
  public readonly prompts: string[] = [];

  /**
   * @param prompt 用户提示。
   * @returns 固定的 end_turn 结果。
   */
  public async run(prompt: string): Promise<AcpRunResult> {
    this.prompts.push(prompt);
    return { finalText: 'done', steps: 1, aborted: false, truncated: false };
  }

  /**
   * @returns 一条历史事件。
   */
  public async load(): Promise<readonly never[]> {
    return [];
  }

  /** 记录取消。 */
  public cancel(): void {
    this.cancels += 1;
  }

  /** 记录释放。 */
  public dispose(): void {
    this.disposes += 1;
  }
}

/** 等待条件成立（轮询微任务；超时即失败）。 */
const waitFor = async (condition: () => boolean, label: string): Promise<void> => {
  for (let index = 0; index < 100; index += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`等待超时：${label}`);
};

test('[acp-server] initialize 声明已实现的会话能力，且不谎报 session/delete', async () => {
  const transport = new FakeAcpTransport();
  const server = new AcpServer({ transport, sessionFactory: async () => new FakeAcpRuntime() }, testHost);
  const running = server.run();
  transport.emit({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: 1, clientCapabilities: {} },
  });
  await waitFor(() => transport.responseOf(1) !== undefined, 'initialize 响应');
  const response = transport.responseOf(1) as { result?: { agentCapabilities?: Record<string, unknown> } };
  const capabilities = response.result?.agentCapabilities as {
    loadSession?: boolean;
    sessionCapabilities?: Record<string, unknown>;
  };
  assert.equal(capabilities.loadSession, true);
  assert.deepEqual(capabilities.sessionCapabilities, { list: {}, resume: {}, close: {} });
  assert.equal('delete' in (capabilities.sessionCapabilities ?? {}), false, '未实现的方法不得声明');
  server.close();
  await running;
});

test('[acp-server] session/new → prompt → cancel → close 全链可走', async () => {
  const transport = new FakeAcpTransport();
  const opened: AcpSessionOptions[] = [];
  const runtimes: FakeAcpRuntime[] = [];
  const factory: AcpSessionFactory = async (options) => {
    opened.push(options);
    const runtime = new FakeAcpRuntime();
    runtimes.push(runtime);
    return runtime;
  };
  const server = new AcpServer({ transport, sessionFactory: factory }, testHost);
  const running = server.run();

  transport.emit({ jsonrpc: '2.0', id: 10, method: 'session/new', params: { cwd: process.cwd() } });
  await waitFor(() => transport.responseOf(10) !== undefined, 'session/new 响应');
  const newResponse = transport.responseOf(10) as { result?: { sessionId?: string } };
  const sessionId = newResponse.result?.sessionId;
  assert.ok(typeof sessionId === 'string' && sessionId.length > 0, 'session/new 必须返回 sessionId');
  assert.equal(opened.length, 1);
  assert.equal(opened[0]?.cwd, process.cwd());

  transport.emit({
    jsonrpc: '2.0',
    id: 11,
    method: 'session/prompt',
    params: { sessionId, prompt: [{ type: 'text', text: 'hi' }] },
  });
  await waitFor(() => transport.responseOf(11) !== undefined, 'session/prompt 响应');
  assert.deepEqual(transport.responseOf(11), {
    jsonrpc: '2.0',
    id: 11,
    result: { stopReason: 'end_turn' },
  });
  assert.deepEqual(runtimes[0]?.prompts, ['hi']);

  transport.emit({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
  await waitFor(() => (runtimes[0]?.cancels ?? 0) === 1, 'session/cancel 通知');

  transport.emit({ jsonrpc: '2.0', id: 12, method: 'session/close', params: { sessionId } });
  await waitFor(() => transport.responseOf(12) !== undefined, 'session/close 响应');
  assert.deepEqual(transport.responseOf(12), { jsonrpc: '2.0', id: 12, result: {} });
  assert.equal(runtimes[0]?.disposes, 1);

  // 重复 close 幂等（不抛未知会话）。
  transport.emit({ jsonrpc: '2.0', id: 13, method: 'session/close', params: { sessionId } });
  await waitFor(() => transport.responseOf(13) !== undefined, '重复 close 响应');
  assert.deepEqual(transport.responseOf(13), { jsonrpc: '2.0', id: 13, result: {} });

  server.close();
  await running;
});

test('[acp-server] 未声明/未实现的 session/delete 按 method-not-found 拒绝', async () => {
  const transport = new FakeAcpTransport();
  const server = new AcpServer({ transport, sessionFactory: async () => new FakeAcpRuntime() }, testHost);
  const running = server.run();
  transport.emit({ jsonrpc: '2.0', id: 20, method: 'session/delete', params: { sessionId: 'x' } });
  await waitFor(() => transport.responseOf(20) !== undefined, 'session/delete 响应');
  const response = transport.responseOf(20) as { error?: { code?: number; message?: string } };
  assert.equal(response.error?.code, -32601);
  assert.match(response.error?.message ?? '', /未知方法/u);
  server.close();
  await running;
});

test('[acp-server] requireAuth 时未认证的 session/new 被拒绝', async () => {
  const transport = new FakeAcpTransport();
  const server = new AcpServer({
    transport,
    sessionFactory: async () => new FakeAcpRuntime(),
    requireAuth: true,
  }, testHost);
  const running = server.run();
  transport.emit({ jsonrpc: '2.0', id: 30, method: 'session/new', params: { cwd: process.cwd() } });
  await waitFor(() => transport.responseOf(30) !== undefined, '未认证 session/new 响应');
  const response = transport.responseOf(30) as { error?: { code?: number } };
  assert.equal(response.error?.code, -32000);
  server.close();
  await running;
});

test('[acp-server] CR2 L2：带 id 的 session/cancel 必须有响应', async () => {
  const transport = new FakeAcpTransport();
  const server = new AcpServer({ transport, sessionFactory: async () => new FakeAcpRuntime() }, testHost);
  const running = server.run();
  transport.emit({ jsonrpc: '2.0', id: 50, method: 'session/cancel', params: {} });
  await waitFor(() => transport.responseOf(50) !== undefined, 'cancel 响应');
  const response = transport.responseOf(50) as { error?: { message?: string } };
  assert.ok(response.error !== undefined, '有 id 必须有响应（不得静默吞掉）');
  assert.match(String(response.error?.message), /通知|sessionId|参数/u);
  server.close();
  await running;
});

test('[acp-server] CR2 M2：并发 session/resume 同一 id 只打开一次', async () => {
  const transport = new FakeAcpTransport();
  const releases: (() => void)[] = [];
  let opened = 0;
  class HistoricRuntime extends FakeAcpRuntime {
    public override async load(): Promise<readonly never[]> {
      return [{ id: 'e1', seq: 1, sessionId: 'same', timestamp: '2026-12-12T00:00:00Z', type: 'user', payload: { content: 'hi' } } as never];
    }
  }
  const server = new AcpServer({
    transport,
    sessionFactory: async () => {
      opened += 1;
      await new Promise<void>((resolve) => releases.push(resolve));
      return new HistoricRuntime();
    },
  }, testHost);
  const running = server.run();
  const resume = (id: number): void => {
    transport.emit({ jsonrpc: '2.0', id, method: 'session/resume', params: { sessionId: 'same', cwd: process.cwd() } });
  };
  resume(60);
  resume(61);
  await waitFor(() => releases.length >= 1, 'sessionFactory 被调用');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(releases.length, 1, '同一 id 的并发打开必须共享同一个 Promise');
  releases[0]?.();
  await waitFor(() => transport.responseOf(60) !== undefined && transport.responseOf(61) !== undefined, '两条 resume 响应');
  assert.equal(opened, 1, '只允许建一个 runtime（旧实现会覆盖注册表并泄漏一个）');
  server.close();
  await running;
});
