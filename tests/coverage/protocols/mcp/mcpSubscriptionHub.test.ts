/**
 * 覆盖率补测：`McpSubscriptionHub`（subscriptions/listen 的 ack/过滤/容量/收尾）。
 *
 * 断言口径：ack 是该流第一条消息且带 subscriptionId；未显式订阅的事件不发；
 * 并发上限 fail-closed；优雅关闭先发完成响应再关流。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { RpcMessage } from '../../../../src/contracts/ports/server/rpcMessage.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpSubscriptionHub } from '../../../../src/protocols/mcp/mcpSubscriptionHub.ts';
import type { McpSubscriptionEvent } from '../../../../src/protocols/mcp/mcpSubscriptionHub.ts';

/** 记录发送与关闭的订阅通道。 */
class FakeChannel {
  /** 已发送消息。 */
  public readonly sent: RpcMessage[] = [];
  /** 关闭次数。 */
  public closes = 0;

  /** @param message 发送。 */
  public readonly send = (message: RpcMessage): void => {
    this.sent.push(message);
  };

  /** 关闭。 */
  public readonly close = (): void => {
    this.closes += 1;
  };
}

test('register：先发 ack（带规整后的过滤条件与 subscriptionId）', () => {
  const hub = new McpSubscriptionHub();
  const channel = new FakeChannel();
  hub.register(
    7,
    {
      toolsListChanged: true,
      promptsListChanged: false,
      resourcesListChanged: true,
      resourceSubscriptions: ['file:///a', 'file:///a', '', 42 as unknown as string],
    },
    channel,
  );
  assert.equal(hub.size(), 1);
  assert.equal(channel.sent.length, 1);
  const ack = channel.sent[0] as unknown as {
    method: string;
    params: { notifications: Record<string, unknown>; _meta: Record<string, unknown> };
  };
  assert.equal(ack.method, McpProtocol.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED);
  assert.deepEqual(ack.params.notifications, {
    toolsListChanged: true,
    resourcesListChanged: true,
    resourceSubscriptions: ['file:///a'],
  });
  assert.deepEqual(ack.params._meta, { [McpProtocol.META_SUBSCRIPTION_ID]: 7 });
});

test('register：空过滤条件 → ack 的 notifications 为空对象；resourceSubscriptions 非数组按空', () => {
  const hub = new McpSubscriptionHub();
  const channel = new FakeChannel();
  hub.register(
    's1',
    { resourceSubscriptions: 'not-array' as unknown as readonly string[] },
    channel,
  );
  const ack = channel.sent[0] as unknown as {
    params: { notifications: Record<string, unknown> };
  };
  assert.deepEqual(ack.params.notifications, {});
});

test('并发上限：超过上限 fail-closed（不静默丢弃）', () => {
  const hub = new McpSubscriptionHub(0);
  const channel = new FakeChannel();
  hub.register(1, {}, channel);
  assert.throws(() => hub.register(2, {}, channel), /并发订阅数超过上限 1/u);
  assert.equal(hub.size(), 1);
});

test('publish：按过滤条件分发，返回实际发送条数', () => {
  const hub = new McpSubscriptionHub();
  const tools = new FakeChannel();
  const prompts = new FakeChannel();
  const resources = new FakeChannel();
  const listChanged = new FakeChannel();
  hub.register(1, { toolsListChanged: true }, tools);
  hub.register(2, { promptsListChanged: true }, prompts);
  hub.register(3, { resourceSubscriptions: ['file:///a'] }, resources);
  hub.register(4, { resourcesListChanged: true }, listChanged);

  const sent = hub.publish({ kind: 'toolsListChanged' });
  assert.equal(sent, 1);
  assert.equal(
    (tools.sent.at(-1) as unknown as { method: string }).method,
    McpProtocol.NOTIFICATION_TOOLS_LIST_CHANGED,
  );

  assert.equal(hub.publish({ kind: 'promptsListChanged' }), 1);
  assert.equal(
    (prompts.sent.at(-1) as unknown as { method: string }).method,
    McpProtocol.NOTIFICATION_PROMPTS_LIST_CHANGED,
  );

  assert.equal(hub.publish({ kind: 'resourcesListChanged' }), 1);
  assert.equal(
    (listChanged.sent.at(-1) as unknown as { method: string }).method,
    McpProtocol.NOTIFICATION_RESOURCES_LIST_CHANGED,
  );
  assert.equal(hub.publish({ kind: 'resourceUpdated', uri: 'file:///a' }), 1);
  const updated = resources.sent.at(-1) as unknown as {
    method: string;
    params: { uri: string; _meta: Record<string, unknown> };
  };
  assert.equal(updated.method, McpProtocol.NOTIFICATION_RESOURCES_UPDATED);
  assert.equal(updated.params.uri, 'file:///a');
  assert.deepEqual(updated.params._meta, { [McpProtocol.META_SUBSCRIPTION_ID]: 3 });

  assert.equal(hub.publish({ kind: 'resourceUpdated', uri: 'file:///other' }), 0);
});

test('publish：未知事件类型不命中任何订阅', () => {
  const hub = new McpSubscriptionHub();
  const channel = new FakeChannel();
  hub.register(1, { toolsListChanged: true }, channel);
  const unknown = { kind: 'mystery' } as unknown as McpSubscriptionEvent;
  assert.equal(hub.publish(unknown), 0);
});

test('close：命中先发完成响应再关流；未命中返回 false', () => {
  const hub = new McpSubscriptionHub();
  const channel = new FakeChannel();
  hub.register('listen-1', {}, channel);
  assert.equal(hub.close('missing'), false);
  assert.equal(hub.close('listen-1'), true);
  assert.equal(hub.size(), 0);
  const completion = channel.sent.at(-1) as {
    id: string;
    result: { resultType: string; _meta: Record<string, unknown> };
  };
  assert.equal(completion.id, 'listen-1');
  assert.equal(completion.result.resultType, 'complete');
  assert.deepEqual(completion.result._meta, { [McpProtocol.META_SUBSCRIPTION_ID]: 'listen-1' });
  assert.equal(channel.closes, 1);
  assert.equal(hub.close('listen-1'), false);
});

test('closeAll：关闭全部并返回数量', () => {
  const hub = new McpSubscriptionHub();
  const first = new FakeChannel();
  const second = new FakeChannel();
  hub.register(1, {}, first);
  hub.register('1', {}, second);
  assert.equal(hub.size(), 2);
  assert.equal(hub.closeAll(), 2);
  assert.equal(hub.size(), 0);
  assert.equal(first.closes, 1);
  assert.equal(second.closes, 1);
  assert.equal(hub.closeAll(), 0);
});
