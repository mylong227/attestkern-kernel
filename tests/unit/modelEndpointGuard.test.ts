/**
 * 模型端点出口守卫（2026-12-05 CR P2）。
 *
 * 模型适配器此前直接把 baseUrl 拼进 fetch：`https://user:pass@host/` 会把凭据带进
 * 代理日志/错误消息。守卫只做两件确定能判的事：合法绝对 URL + 禁止内嵌凭据。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ModelEndpointGuard } from '../../src/kernel/adapters/model/modelEndpointGuard.ts';

test('合法端点原样返回（https 与本地 http 都允许）', () => {
  assert.equal(
    ModelEndpointGuard.assert('https://api.example.com/v1/messages'),
    'https://api.example.com/v1/messages',
  );
  assert.equal(
    ModelEndpointGuard.assert('http://127.0.0.1:11434/api/chat'),
    'http://127.0.0.1:11434/api/chat',
  );
});

test('内嵌凭据的端点 fail-closed', () => {
  assert.throws(
    () => ModelEndpointGuard.assert('https://user:pass@api.example.com/v1'),
    /不得内嵌凭据/u,
  );
  assert.throws(() => ModelEndpointGuard.assert('https://token@api.example.com/v1'), /凭据/u);
});

test('不可解析的端点 fail-closed', () => {
  assert.throws(() => ModelEndpointGuard.assert('not a url'), /合法 URL/u);
});
