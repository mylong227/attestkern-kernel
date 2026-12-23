/**
 * Wave 9 / protocols 收口补测：MCP 方法服务与无状态订阅的通知路由、
 * mcpAuthFlow 监听/iss 分支、mcpClient 资源形状回退、AG-UI 事件流取消分支。
 *
 * 全部走内存传输/内存流，零出网。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { afterEach, test, vi } from 'vitest';

import type { RpcMessage } from '../../../../src/contracts/server/jsonRpc.ts';
import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpStatelessClient } from '../../../../src/protocols/mcp/mcpStatelessClient.ts';
import { AcpStdioTransport } from '../../../../src/protocols/acp/acpStdioTransport.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 内存 MCP 传输：记录出站、注入入站。 */
class FakeTransport implements Transport {
  public readonly sent: RpcMessage[] = [];
  private listener: ((message: RpcMessage) => void) | undefined;

  public send(message: RpcMessage): void {
    this.sent.push(message);
  }

  public onMessage(callback: (message: RpcMessage) => void): void {
    this.listener = callback;
  }

  /** 注入一条入站通知。 */
  public notify(method: string, params: Record<string, unknown> | undefined): void {
    this.listener?.({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
  }

  /** 注入一条响应。 */
  public respond(id: number, result: unknown): void {
    this.listener?.({ jsonrpc: '2.0', id, result });
  }

  /** 订阅 listen 请求的出站 id（ack 路由键）。 */
  public lastRequestId(): number | undefined {
    for (let index = this.sent.length - 1; index >= 0; index -= 1) {
      const message = this.sent[index];
      if (message !== undefined && 'id' in message && typeof message.id === 'number') {
        return message.id;
      }
    }
    return undefined;
  }
}

test('McpStatelessClient.listen：ack 兑现过滤器；订阅通知路由 onNotification；ack 缺 notifications 空对象', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 5_000 });

  const notifications: unknown[] = [];
  const listenPromise = client.listen({ toolsListChanged: true }, {
    onNotification: (message) => notifications.push(message),
  });
  const requestId = transport.lastRequestId();
  assert.ok(requestId !== undefined);

  // ack：携带 notifications 过滤器回显。
  transport.notify(McpProtocol.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED, {
    _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: requestId },
    notifications: { toolsListChanged: true },
  });
  const subscription = await listenPromise;
  assert.equal(subscription.id, requestId);
  assert.deepEqual(subscription.acknowledged, { toolsListChanged: true });

  // 订阅通知：路由到 onNotification。
  transport.notify('notifications/tools/list_changed', {
    _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: requestId },
  });
  assert.equal(notifications.length, 1);

  // 未知 subscriptionId 的通知：静默忽略（不路由、不抛）。
  transport.notify('notifications/other', {
    _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: 424_242 },
  });
  assert.equal(notifications.length, 1);

  // 无 _meta 的通知：直接忽略。
  transport.notify('notifications/no-meta', undefined);
  assert.equal(notifications.length, 1);

  await subscription.close();
  client.close();
});

test('McpStatelessClient.listen：ack 无 notifications 字段时过滤器按空对象兑现', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 5_000 });
  const listenPromise = client.listen({ promptsListChanged: true });
  const requestId = transport.lastRequestId();
  assert.ok(requestId !== undefined);
  transport.notify(McpProtocol.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED, {
    _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: requestId },
  });
  const subscription = await listenPromise;
  assert.deepEqual(subscription.acknowledged, {});
  subscription.close();
  client.close();
});

test('McpStatelessClient.listen：字符串 subscriptionId 与数字键不互通（同 id 字符串形态查不到）', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 5_000 });
  const listenPromise = client.listen({ resourcesListChanged: true });
  const requestId = transport.lastRequestId();
  assert.ok(requestId !== undefined);
  // keyOf 带类型前缀：字符串形态与数字形态不互通，故该 ack 不路由到在途订阅（仍等待）。
  transport.notify(McpProtocol.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED, {
    _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: String(requestId) },
    notifications: { resourcesListChanged: true },
  });
  await assert.rejects(listenPromise, /ack 超时/u);
  client.close();
});

test('McpStatelessClient.readResource：contents 首项 uri 覆盖请求 uri 的形状', async () => {
  const transport = new FakeTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 5_000 });
  const pending = client.readResource('file:///requested');
  const requestId = transport.lastRequestId();
  assert.ok(requestId !== undefined);
  transport.respond(requestId, {
    contents: [{ uri: 'file:///actual', mimeType: 'text/x-md', text: 'body' }],
  });
  assert.deepEqual(await pending, {
    uri: 'file:///actual',
    mimeType: 'text/x-md',
    text: 'body',
  });
  client.close();
});

test('AcpStdioTransport：输入 EOF（close）与输出流 error 都触发关闭回调（幂等）', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const transport = new AcpStdioTransport(input, output, testHost.log);
  let closed = 0;
  transport.onClose(() => {
    closed += 1;
  });
  // readline 先挂 onerror 并把 error re-emit 到 Interface 实例：interface 无监听时同步 emit
  // 会以 uncaught 击穿（真实 stdin EPIPE 路径同理）——input 侧守卫只在「interface 已有 error
  // 监听」时可达，那是消费方的职责。此处覆盖可达面：output error 守卫 + EOF 关闭。
  output.emit('error', new Error('EPIPE'));
  assert.equal(closed, 1);
  // 幂等：EOF 关闭不再重复触发。
  input.end();
  await new Promise<void>((resolve) => {
    process.nextTick(resolve);
  });
  assert.equal(closed, 1);
});
