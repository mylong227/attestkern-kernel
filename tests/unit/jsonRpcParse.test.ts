/**
 * `JsonRpc.parse` 判据（2026-11-15）：协议边界最外层的严格形状守卫。
 *
 * 为什么单列：M50 之前只查「有 jsonrpc 键」，版本降级帧（`1.0`）、缺 method 的调用帧、
 * 对象/数组 id 全部放行到下游分发。`parse` 是 MCP / ACP / AG-UI 三条协议共同的第一道
 * 门，错的帧在这里必须变成 `undefined`（fail-closed），而不是让下游猜。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { JsonRpc, jsonRpc } from '../../src/contracts/server/jsonRpc.ts';

test('JsonRpc.parse：合法请求 / 通知 / 响应', () => {
  const request = jsonRpc.parse('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
  assert.ok(request !== undefined);
  assert.equal(jsonRpc.isRequest(request), true);
  assert.equal(jsonRpc.isCall(request), true);

  const notification = jsonRpc.parse('{"jsonrpc":"2.0","method":"initialized"}');
  assert.ok(notification !== undefined);
  assert.equal(jsonRpc.isRequest(notification), false);
  assert.equal(jsonRpc.isCall(notification), true);

  const response = jsonRpc.parse('{"jsonrpc":"2.0","id":"r-1","result":null}');
  assert.ok(response !== undefined);
  assert.equal(jsonRpc.isCall(response), false);

  const failure = jsonRpc.parse('{"jsonrpc":"2.0","id":7,"error":{"code":-32601,"message":"no"}}');
  assert.ok(failure !== undefined);
});

test('JsonRpc.parse：非法形状一律 fail-closed（版本 / method / id / 响应缺字段）', () => {
  const cases = [
    'not json',
    'null',
    '[]',
    '"2.0"',
    '{"jsonrpc":"1.0","id":1,"method":"m"}',
    '{"jsonrpc":"2.0","id":{},"method":"m"}',
    '{"jsonrpc":"2.0","id":[1],"method":"m"}',
    '{"jsonrpc":"2.0","method":""}',
    '{"jsonrpc":"2.0","id":1}',
  ];
  for (const raw of cases) {
    assert.equal(jsonRpc.parse(raw), undefined, `${raw} 应被拒`);
  }
});

test('JsonRpc：构造器与解析器同一形状口径', () => {
  const rpc = new JsonRpc();
  assert.deepEqual(rpc.request(1, 'm', { a: 1 }), {
    jsonrpc: '2.0',
    id: 1,
    method: 'm',
    params: { a: 1 },
  });
  assert.deepEqual(rpc.notify('n', { a: 1 }), { jsonrpc: '2.0', method: 'n', params: { a: 1 } });
  assert.deepEqual(rpc.response(2, 'ok'), { jsonrpc: '2.0', id: 2, result: 'ok' });
  assert.deepEqual(rpc.errorResponse(3, -32601, 'no'), {
    jsonrpc: '2.0',
    id: 3,
    error: { code: -32601, message: 'no' },
  });
});
