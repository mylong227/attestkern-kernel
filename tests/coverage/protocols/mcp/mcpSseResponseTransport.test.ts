/**
 * 覆盖率补测：`McpSseResponseTransport`（按 POST 请求分流 SSE 帧）。
 *
 * 断言口径：响应按 request id 路由、订阅通知按 `_meta.subscriptionId` 路由、其余走 fallback；
 * 写完普通响应即注销流；通道 close 后再写不产出帧。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { RpcMessage } from '../../../../src/contracts/ports/server/rpcMessage.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpSseResponseTransport } from '../../../../src/protocols/mcp/mcpSseResponseTransport.ts';
import type { McpSseFrame } from '../../../../src/protocols/mcp/mcpSseResponseTransport.ts';

/** 记录写入帧的 writer。 */
class FrameSink {
  /** 已写入帧。 */
  public readonly frames: McpSseFrame[] = [];

  /** 写入一帧。 */
  public readonly write = (frame: McpSseFrame): void => {
    this.frames.push(frame);
  };
}

test('encode：event 缺省为 message，格式为 event/data/空行', () => {
  assert.equal(McpSseResponseTransport.encode({ data: '{"a":1}' }), 'event: message\ndata: {"a":1}\n\n');
  assert.equal(
    McpSseResponseTransport.encode({ event: 'endpoint', data: '/mcp' }),
    'event: endpoint\ndata: /mcp\n\n',
  );
});

test('send：响应按 id 路由到已登记流，写完后注销', () => {
  const fallback = new FrameSink();
  const transport = new McpSseResponseTransport(fallback.write);
  const sink = new FrameSink();
  transport.registerStream(1, sink.write);
  assert.equal(transport.streamCount(), 1);

  transport.send({ jsonrpc: '2.0', id: 1, result: { ok: true } });
  assert.equal(sink.frames.length, 1);
  assert.equal(sink.frames[0]?.data, '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}');
  assert.equal(fallback.frames.length, 0);
  assert.equal(transport.streamCount(), 0);
});

test('send：无匹配响应流 / 通知无 subscriptionId → fallback', () => {
  const fallback = new FrameSink();
  const transport = new McpSseResponseTransport(fallback.write);
  transport.send({ jsonrpc: '2.0', id: 9, result: null });
  transport.send({ jsonrpc: '2.0', method: 'notifications/progress', params: {} });
  transport.send({ jsonrpc: '2.0', method: 'notifications/progress' });
  assert.equal(fallback.frames.length, 3);
});

test('send：通知按 _meta.subscriptionId 路由（数字/字符串键不混淆）', () => {
  const fallback = new FrameSink();
  const transport = new McpSseResponseTransport(fallback.write);
  const numeric = new FrameSink();
  const text = new FrameSink();
  transport.registerStream(1, numeric.write);
  transport.registerStream('1', text.write);

  const notification = (id: number | string): RpcMessage => ({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: { _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: id } },
  });
  transport.send(notification(1));
  transport.send(notification('1'));
  assert.equal(numeric.frames.length, 1);
  assert.equal(text.frames.length, 1);
  assert.equal(fallback.frames.length, 0);

  // 订阅 id 指向未登记流 / _meta 非对象 / 类型不支持 → fallback。
  transport.send(notification(7));
  transport.send({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: { _meta: 'raw' },
  } as unknown as RpcMessage);
  transport.send({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: { _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: true } },
  });
  assert.equal(fallback.frames.length, 3);
});

test('register/unregister 与 onMessage/deliver', () => {
  const fallback = new FrameSink();
  const transport = new McpSseResponseTransport(fallback.write);
  const received: RpcMessage[] = [];
  transport.onMessage((message) => received.push(message));
  const sink = new FrameSink();
  transport.registerStream('req-1', sink.write);
  transport.unregisterStream('req-1');
  assert.equal(transport.streamCount(), 0);
  transport.registerStream('req-2', sink.write);
  transport.unregisterStream('missing');
  assert.equal(transport.streamCount(), 1);

  const request: RpcMessage = { jsonrpc: '2.0', id: 'req-3', method: 'ping' };
  transport.deliver(request);
  assert.deepEqual(received, [request]);
});

test('openSubscription：未登记返回 undefined；登记后 send/close 生效', () => {
  const fallback = new FrameSink();
  const transport = new McpSseResponseTransport(fallback.write);
  assert.equal(transport.openSubscription('none'), undefined);

  const sink = new FrameSink();
  transport.registerStream('listen-1', sink.write);
  const channel = transport.openSubscription('listen-1');
  assert.ok(channel !== undefined);
  channel.send({ jsonrpc: '2.0', method: 'notifications/message', params: {} });
  assert.equal(sink.frames.length, 1);
  channel.close();
  assert.equal(transport.streamCount(), 0);
  // 通道已关闭：再写不产出帧（writeTo 找不到流）。
  channel.send({ jsonrpc: '2.0', method: 'notifications/message', params: {} });
  assert.equal(sink.frames.length, 1);
});
