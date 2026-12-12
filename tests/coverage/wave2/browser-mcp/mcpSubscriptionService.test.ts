/**
 * `McpSubscriptionService` 覆盖率补测（wave2 / browser-mcp）。
 *
 * 传输通道为进程内桩；订阅中枢（McpSubscriptionHub）保持真实实现以验证 ack / 过滤 / 容量语义。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import type { RequestId } from '../../../../src/contracts/ports/server/requestId.ts';
import type { ParsedMcpRequestContext } from '../../../../src/protocols/mcp/mcpRequestContext.ts';
import { McpSubscriptionService } from '../../../../src/protocols/mcp/mcpSubscriptionService.ts';
import { McpSubscriptionHub } from '../../../../src/protocols/mcp/mcpSubscriptionHub.ts';
import type { McpSubscriptionEvent } from '../../../../src/protocols/mcp/mcpSubscriptionHub.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';

class FakeChannel {
  public readonly messages: unknown[] = [];
  public closes = 0;

  public send(message: unknown): void {
    this.messages.push(message);
  }

  public close(): void {
    this.closes += 1;
  }
}

class FakeTransport {
  public readonly sent: unknown[] = [];
  public split: FakeChannel | undefined;
  public readonly opened: RequestId[] = [];

  public send(message: unknown): void {
    this.sent.push(message);
  }

  public openSubscription(id: RequestId): FakeChannel | undefined {
    this.opened.push(id);
    return this.split;
  }
}

const contextOf = (modern: boolean): ParsedMcpRequestContext =>
  ({ modern } as unknown as ParsedMcpRequestContext);

afterEach(() => {
  vi.restoreAllMocks();
});

const serviceOf = (
  transport: FakeTransport,
  max?: number,
): McpSubscriptionService =>
  new McpSubscriptionService(transport as unknown as Transport, max);

test('listen：legacy 请求（无每请求 _meta）拒绝', () => {
  const service = serviceOf(new FakeTransport());
  assert.throws(
    () => service.listen({}, contextOf(false), 1),
    /subscriptions\/listen 需要 2026-07-28/u,
  );
});

test('listen：过滤器形状非法时给出 -32602 语义错误', () => {
  const service = serviceOf(new FakeTransport());
  const cases: Record<string, unknown>[] = [
    { notifications: [] },
    { notifications: 'all' },
    { notifications: null },
    { notifications: { resourceSubscriptions: 'file:///a' } },
  ];
  for (const params of cases) {
    assert.throws(() => service.listen(params, contextOf(true), 1), /notifications/u);
  }
});

test('listen：过滤器规整（布尔位 / URI 去空去重）并先发 ack', () => {
  const transport = new FakeTransport();
  const split = new FakeChannel();
  transport.split = split;
  const service = serviceOf(transport);
  service.listen(
    {
      notifications: {
        toolsListChanged: true,
        promptsListChanged: 'yes',
        resourcesListChanged: true,
        resourceSubscriptions: ['file:///a', '', 'file:///a', 7, 'file:///b'],
      },
    },
    contextOf(true),
    42,
  );

  assert.deepEqual(transport.opened, [42]);
  assert.equal(split.messages.length, 1);
  const ack = split.messages[0] as {
    readonly method: string;
    readonly params: {
      readonly notifications: {
        readonly toolsListChanged?: boolean;
        readonly promptsListChanged?: boolean;
        readonly resourcesListChanged?: boolean;
        readonly resourceSubscriptions?: readonly string[];
      };
      readonly _meta: Record<string, unknown>;
    };
  };
  assert.equal(ack.method, McpProtocol.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED);
  assert.deepEqual(ack.params.notifications, {
    toolsListChanged: true,
    resourcesListChanged: true,
    resourceSubscriptions: ['file:///a', 'file:///b'],
  });
  assert.equal(ack.params._meta[McpProtocol.META_SUBSCRIPTION_ID], 42);
});

test('publish：按过滤条件分发，返回实际发送条数', () => {
  const transport = new FakeTransport();
  const split = new FakeChannel();
  transport.split = split;
  const service = serviceOf(transport);

  service.listen(
    { notifications: { toolsListChanged: true } },
    contextOf(true),
    1,
  );
  service.listen(
    {
      notifications: {
        promptsListChanged: true,
        resourcesListChanged: true,
        resourceSubscriptions: ['file:///a'],
      },
    },
    contextOf(true),
    2,
  );
  service.listen({}, contextOf(true), 3);

  assert.equal(service.publish({ kind: 'toolsListChanged' }), 1);
  assert.equal(service.publish({ kind: 'promptsListChanged' }), 1);
  assert.equal(service.publish({ kind: 'resourcesListChanged' }), 1);
  assert.equal(service.publish({ kind: 'resourceUpdated', uri: 'file:///a' }), 1);
  assert.equal(service.publish({ kind: 'resourceUpdated', uri: 'file:///other' }), 0);
  assert.equal(service.publish({ kind: 'bogus' } as unknown as McpSubscriptionEvent), 0);

  const methods = split.messages
    .slice(1)
    .map((message) => (message as { readonly method: string }).method);
  assert.ok(methods.includes(McpProtocol.NOTIFICATION_TOOLS_LIST_CHANGED));
  assert.ok(methods.includes(McpProtocol.NOTIFICATION_PROMPTS_LIST_CHANGED));
  assert.ok(methods.includes(McpProtocol.NOTIFICATION_RESOURCES_LIST_CHANGED));
  assert.ok(methods.includes(McpProtocol.NOTIFICATION_RESOURCES_UPDATED));
});

test('cancel：数字 / 字符串 id 关闭对应订阅，其他形状忽略', () => {
  const transport = new FakeTransport();
  const split = new FakeChannel();
  transport.split = split;
  const service = serviceOf(transport);
  service.listen({}, contextOf(true), 7);
  service.listen({}, contextOf(true), 'abc');
  service.listen({}, contextOf(true), 9);

  service.cancel(7, '');
  service.cancel('abc', '');
  service.cancel({ id: 9 }, '');
  service.cancel(undefined, '');

  assert.equal(split.closes, 2);
  const completions = split.messages.filter(
    (message) => (message as { readonly id?: unknown }).id !== undefined,
  );
  assert.equal(completions.length, 2);

  assert.equal(service.publish({ kind: 'toolsListChanged' }), 0);
});

test('cancel：归属不符的取消被忽略（同一端点内不互相干扰）', () => {
  // 2026-12-12 CR5/p25-4：取消必须带归属（`_meta.clientInfo` 签名），否则别的客户端
  // 只要猜中 requestId 就能关掉这条订阅流（对端「莫名结束」且无本地错误）。
  const transport = new FakeTransport();
  const split = new FakeChannel();
  transport.split = split;
  const service = serviceOf(transport);
  const clientA = { modern: true, clientInfo: { name: 'client-a', version: '1.0' } } as unknown as ParsedMcpRequestContext;
  service.listen({ notifications: { toolsListChanged: true } }, clientA, 11);
  service.cancel(11, 'client-b@1.0');
  assert.equal(service.publish({ kind: 'toolsListChanged' }), 1, '非归属方关不掉订阅');
  service.cancel(11, 'client-a@1.0');
  assert.equal(service.publish({ kind: 'toolsListChanged' }), 0, '归属一致才关闭');
});

test('closeAll：关闭全部订阅并返回数量', () => {
  const transport = new FakeTransport();
  const split = new FakeChannel();
  transport.split = split;
  const service = serviceOf(transport);
  service.listen({}, contextOf(true), 1);
  service.listen({}, contextOf(true), 2);
  assert.equal(service.closeAll(), 2);
  assert.equal(split.closes, 2);
  assert.equal(service.closeAll(), 0);
});

test('容量：超过并发上限时 fail-closed 并映射为内部错误', () => {
  const transport = new FakeTransport();
  transport.split = new FakeChannel();
  const service = serviceOf(transport, 1);
  service.listen({}, contextOf(true), 1);
  assert.throws(() => service.listen({}, contextOf(true), 2), /上限/u);
});

test('中枢抛非 Error 值时错误消息仍可读', () => {
  vi.spyOn(McpSubscriptionHub.prototype, 'register').mockImplementation(() => {
    throw 'raw-hub-failure';
  });
  const service = serviceOf(new FakeTransport());
  assert.throws(() => service.listen({}, contextOf(true), 1), /raw-hub-failure/u);
});

test('通道：传输不支持按请求分流时回落共享通道', () => {
  const transport = new FakeTransport();
  const service = serviceOf(transport);
  service.listen({ notifications: { toolsListChanged: true } }, contextOf(true), 5);
  assert.equal(transport.sent.length, 1);

  transport.split = undefined;
  assert.equal(service.publish({ kind: 'toolsListChanged' }), 1);
  assert.equal(transport.sent.length, 2);
  const notification = transport.sent[1] as {
    readonly method: string;
    readonly params: { readonly _meta: Record<string, unknown> };
  };
  assert.equal(notification.method, McpProtocol.NOTIFICATION_TOOLS_LIST_CHANGED);
  assert.equal(notification.params._meta[McpProtocol.META_SUBSCRIPTION_ID], 5);

  service.cancel(5, '');
  assert.equal(transport.sent.length, 3);
});

test('过滤器：空对象注册后不匹配任何事件', () => {
  const transport = new FakeTransport();
  const split = new FakeChannel();
  transport.split = split;
  const service = serviceOf(transport);
  service.listen({ notifications: {} }, contextOf(true), 1);
  assert.equal(service.publish({ kind: 'toolsListChanged' }), 0);
  assert.equal(split.messages.length, 1, '只有 ack 一条');
});
