/**
 * HostFacade 端口契约与缺省实现的行为契约（阶段3步骤3.4-c3-g/h）。
 *
 * 端口化后协议层只认 {@link HostFacade}；本测试锁定缺省实现的语义
 * （独立客户端不写日志、无恢复现场、回环判定单一真源）与组合根实现的委托行为。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { NoopHostLogger } from '../../src/contracts/ports/host/noopHostLogger.ts';
import { NoopHostResumeGate } from '../../src/contracts/ports/host/noopHostResumeGate.ts';
import { ENV } from '../../src/contracts/ports/config/envName.ts';
import { LoopbackHost } from '../../src/foundation/loopbackHost.ts';
import { DefaultHostFacade } from '../../src/kernel/composition/defaultHostFacade.ts';

test('NoopHostLogger：日志级别无副作用，trace 查询与透传保持缺省语义', () => {
  const logger = new NoopHostLogger();
  logger.debug('debug', { a: 1 });
  logger.info('info');
  logger.warn('warn', { b: 2 });
  logger.error('error');
  assert.equal(logger.currentTrace(), undefined);
  assert.equal(logger.nextTraceId(), '');
  assert.equal(logger.nextTraceId('provided'), 'provided');
  let ran = false;
  assert.equal(logger.withTrace('trace-id', () => { ran = true; return 7; }), 7);
  assert.equal(ran, true);
});

test('NoopHostResumeGate：无内核恢复现场时恒为 undefined', () => {
  assert.equal(new NoopHostResumeGate().currentTool(), undefined);
});

test('LoopbackHost：归一与回环判定覆盖空白 / 大小写 / IPv6 方括号', () => {
  assert.equal(LoopbackHost.normalize('  LOCALHOST  '), 'localhost');
  assert.equal(LoopbackHost.normalize('[::1]'), '::1');
  assert.equal(LoopbackHost.normalize('example.com'), 'example.com');
  for (const host of ['127.0.0.1', '::1', 'localhost', '[::1]', ' LOCALHOST ']) {
    assert.equal(LoopbackHost.isLoopback(host), true);
  }
  assert.equal(LoopbackHost.isLoopback('example.com'), false);
  assert.equal(LoopbackHost.isLoopback('127.0.0.2'), false);
});

test('协议宿主只读取本实例的启动快照，子进程仅继承允许的键', () => {
  const envSnapshot = Object.freeze({
    [ENV.mcpAllowlist]: '  local-service  ', [ENV.maxSteps]: '9', [ENV.repoMap]: '1',
    PATH: 'host-bin', PRIVATE_HOST_VALUE: 'host-only',
  });
  const host = new DefaultHostFacade({ envSnapshot, httpMaxConnections: 31 });
  const other = new DefaultHostFacade({ envSnapshot: { [ENV.repoMap]: '0' }, httpMaxConnections: 12 });
  host.env.withSnapshot({ [ENV.maxSteps]: '999', PATH: 'ambient-bin' }, () => {
    assert.equal(host.env.current(), envSnapshot);
    assert.equal(host.env.raw(ENV.mcpAllowlist), '  local-service  ');
    assert.equal(host.env.text(ENV.mcpAllowlist), 'local-service');
    assert.equal(host.env.int(ENV.maxSteps, 5), 9);
    assert.equal(host.env.int(ENV.maxSteps, 5, 10), 5);
    assert.equal(host.env.bool(ENV.repoMap, false), true);
    assert.equal(other.env.bool(ENV.repoMap, true), false);
    assert.equal(other.env.int(ENV.maxSteps, 5), 5);
    assert.deepEqual(host.env.childProcess(), { PATH: 'host-bin' });
  });
  assert.equal(host.limits.httpMaxConnections({ http: { maxConnections: 45 } }), 45);
  assert.equal(host.limits.httpMaxConnections(undefined), 31);
  assert.equal(other.limits.httpMaxConnections(undefined), 12);
});

test('DefaultHostFacade：日志 / ID / 环境 / 限制 / 归属目录端口委托 kernel 实现', () => {
  const host = new DefaultHostFacade();
  host.log.debug('host.debug');
  host.log.info('host.info');
  host.log.warn('host.warn');
  host.log.error('host.error');
  const trace = host.log.currentTrace();
  assert.ok(trace === undefined || typeof trace === 'string');
  assert.equal(typeof host.log.nextTraceId(), 'string');
  assert.equal(host.log.withTrace('trace-a', () => 11), 11);

  assert.match(host.ids.next('unit'), /unit/u);
  assert.equal(typeof host.env.current(), 'object');
  assert.equal(host.env.raw(ENV.mcpAllowlist), process.env[ENV.mcpAllowlist]);
  assert.equal(host.env.text(ENV.mcpAllowlist, 'fallback'), 'fallback');
  assert.equal(host.env.int(ENV.mcpAllowlist, 42), 42);
  assert.equal(host.env.bool(ENV.mcpAllowlist, false), false);
  assert.equal(typeof host.env.childProcess(), 'object');
  // withSnapshot：快照内 current/raw 读到注入值，退出后恢复——core 经端口隔离每回合 env 的语义基础。
  host.env.withSnapshot({ [ENV.mcpAllowlist]: 'snapshot-server' }, () => {
    assert.equal(host.env.current()[ENV.mcpAllowlist], 'snapshot-server');
    assert.equal(host.env.raw(ENV.mcpAllowlist), 'snapshot-server');
  });
  assert.equal(host.env.raw(ENV.mcpAllowlist), process.env[ENV.mcpAllowlist]);
  assert.equal(typeof host.limits.httpMaxConnections(undefined), 'number');
  assert.equal(typeof host.home.dir(), 'string');
  assert.equal(typeof host.home.sessionsDir(), 'string');
  assert.equal(typeof host.home.tmpRoot(), 'string');
});

test('DefaultHostFacade：端口 / 鉴权 / 挂起请求 / 恢复现场 / 传输端口可用', async () => {
  const host = new DefaultHostFacade();
  assert.equal(host.ports.isBlocked(0), false);
  const port = await host.ports.acquire('127.0.0.1');
  assert.ok(port > 0);

  assert.equal(host.auth.tokenEnv, ENV.serveToken);
  assert.equal(host.auth.normalizeHost(' LOCALHOST '), 'localhost');
  assert.equal(host.auth.isLoopback('127.0.0.1'), true);
  assert.ok(host.auth.bindHostAllowList('127.0.0.1').length > 0);
  assert.equal(typeof host.auth.generateToken(), 'string');
  assert.match(host.auth.cookieHeader('token'), /token/u);
  host.auth.assertBindSafe('127.0.0.1');
  const guard = host.auth.create('', [], []);
  assert.equal(guard.enabled, false);
  assert.equal(guard.verify({ url: '/mcp', headers: {} }), true);

  const digest = host.pending.digestOf({ b: 2, a: 1 });
  assert.equal(digest.length, 64);
  const token = host.pending.newResumeToken();
  assert.equal(token.length, 32);
  const pendingItem = host.pending.approval({
    requestId: 'r1', toolName: 'tool', target: 't', args: {}, kind: 'question',
  });
  assert.equal(pendingItem.requestId, 'r1');
  assert.equal(typeof pendingItem.resumeToken, 'string');
  host.pending.assertResumeMatches(pendingItem, {
    requestId: 'r1', resumeToken: pendingItem.resumeToken, action: 'deny',
  });
  assert.equal(host.resume.currentTool(), undefined);

  const transport = host.transports.line(() => undefined, () => undefined);
  assert.equal(typeof transport.send, 'function');
  assert.equal(typeof transport.onMessage, 'function');
});
