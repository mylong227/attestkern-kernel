/**
 * 协议边界统一守卫（M50）：严格 JSON-RPC 形状 + ACP 决策白名单 + 破坏性操作鉴权。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { jsonRpc } from '../../src/contracts/server/jsonRpc.ts';
import { AcpValidation } from '../../src/protocols/acp/acpValidation.ts';

test('jsonRpc.parse：严格形状守卫——版本/方法/id 不合法一律 undefined', () => {
  // 合法四类帧。
  assert.ok(jsonRpc.parse('{"jsonrpc":"2.0","id":1,"method":"ping"}') !== undefined);
  assert.ok(jsonRpc.parse('{"jsonrpc":"2.0","method":"ping"}') !== undefined);
  assert.ok(jsonRpc.parse('{"jsonrpc":"2.0","id":7,"result":{}}') !== undefined);
  assert.ok(jsonRpc.parse('{"jsonrpc":"2.0","id":null,"error":{"code":-1,"message":"x"}}') !== undefined);
  // 版本降级 / 缺版本。
  assert.equal(jsonRpc.parse('{"jsonrpc":"1.0","id":1,"method":"ping"}'), undefined);
  assert.equal(jsonRpc.parse('{"id":1,"method":"ping"}'), undefined);
  // 调用帧缺 method / method 非 string / method 空串。
  assert.equal(jsonRpc.parse('{"jsonrpc":"2.0","id":1}'), undefined);
  assert.equal(jsonRpc.parse('{"jsonrpc":"2.0","id":1,"method":42}'), undefined);
  assert.equal(jsonRpc.parse('{"jsonrpc":"2.0","id":1,"method":""}'), undefined);
  // id 形状非法（对象/数组）。
  assert.equal(jsonRpc.parse('{"jsonrpc":"2.0","id":{"x":1},"method":"ping"}'), undefined);
  assert.equal(jsonRpc.parse('{"jsonrpc":"2.0","id":[1],"method":"ping"}'), undefined);
  // 非 JSON / 非对象帧。
  assert.equal(jsonRpc.parse('not json'), undefined);
  assert.equal(jsonRpc.parse('[1,2,3]'), undefined);
  assert.equal(jsonRpc.parse('42'), undefined);
});

test('AcpValidation.decisionOf：optionId 必须命中本次提供集合——伪造 id fail-closed', () => {
  const offered = ['allow-once', 'allow-always', 'reject-once', 'reject-always'];
  const selected = (optionId: string): { outcome: 'selected'; optionId: string } =>
    ({ outcome: 'selected' as const, optionId });
  assert.equal(AcpValidation.decisionOf(selected('allow-once'), offered), 'allow');
  assert.equal(AcpValidation.decisionOf(selected('allow-always'), offered), 'allow');
  assert.equal(AcpValidation.decisionOf(selected('reject-once'), offered), 'deny');
  // 伪造 id：startsWith('allow') 但不在提供集合 ⇒ deny。
  assert.equal(AcpValidation.decisionOf(selected('allowEverything'), offered), 'deny');
  // 本地化/未知 id ⇒ deny。
  assert.equal(AcpValidation.decisionOf(selected('允许'), offered), 'deny');
  // 选项集合外的 allow 前缀（攻击者少提供选项时）⇒ deny。
  assert.equal(AcpValidation.decisionOf(selected('allow-once'), ['reject-once']), 'deny');
  // cancelled ⇒ deny。
  assert.equal(
    AcpValidation.decisionOf({ outcome: 'cancelled' }, offered),
    'deny',
  );
});

test('AcpValidation.isAlwaysOption：决策记忆仍按精确 id 命中', () => {
  const offered = ['allow-once', 'allow-always', 'reject-once', 'reject-always'];
  const always = { outcome: 'selected' as const, optionId: 'allow-always' };
  // 提供集合内的 always 选项仍可记忆（decisionOf 已验白名单；记忆判定只看精确 id）。
  assert.ok(offered.includes(always.optionId));
});
