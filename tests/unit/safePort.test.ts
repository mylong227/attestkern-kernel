/**
 * `SafePort` 判据（2026-11-15）：本地回环服务不能落到 Fetch 规范的坏端口。
 *
 * 背景：Windows 动态端口范围本机为 1024–60000，`port: 0` 可能分到 6000/5060/6665…
 * 服务能起来但浏览器/Node `fetch` 直接 `bad port`。本判据钉住坏端口表边界与
 * `acquire()` 的返回性质（>0 且不在坏端口表）。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { Server } from 'node:net';

import { SafePort } from '../../src/kernel/workbench/safePort.ts';
import { SafePortProbe } from '../../src/kernel/workbench/safePortProbe.ts';

test('分配器不返回有效端口时有界重试并报告不可用', async () => {
  let attempts = 0;
  const port = new SafePort(async () => { attempts += 1; return 0; });
  await assert.rejects(port.acquire('127.0.0.1'), /SAFE_PORT_UNAVAILABLE/u);
  assert.equal(attempts, 32);
});

test('分配器失败应原样拒绝，不应返回未绑定的端口', async () => {
  const failure = new Error('listen failed');
  const port = new SafePort(async () => { throw failure; });
  await assert.rejects(port.acquire('127.0.0.1'), failure);
});

test('SafePortProbe：监听地址不可读时回落为 0', async () => {
  const address = vi.spyOn(Server.prototype, 'address').mockReturnValueOnce(null);
  try {
    assert.equal(await new SafePortProbe().allocate('127.0.0.1'), 0);
  } finally {
    address.mockRestore();
  }
});

test('SafePortProbe：监听失败原样拒绝', async () => {
  const failure = new Error('listen failed');
  const listen = vi.spyOn(Server.prototype, 'listen');
  listen.mockImplementationOnce(() => {
    const server = listen.mock.contexts[0] as Server;
    queueMicrotask(() => server.emit('error', failure));
    return server;
  });
  try {
    await assert.rejects(new SafePortProbe().allocate('127.0.0.1'), failure);
  } finally {
    listen.mockRestore();
  }
});

test('SafePort：Fetch 坏端口表边界', () => {
  for (const port of [6000, 5060, 5061, 6665, 6667, 6669, 6679, 6697, 10080, 4045, 4190]) {
    assert.equal(SafePort.isBlocked(port), true, `${port} 应为坏端口`);
  }
  for (const port of [1024, 3000, 8080, 9810, 6001, 6664, 6670]) {
    assert.equal(SafePort.isBlocked(port), false, `${port} 不应被判为坏端口`);
  }
});

test('SafePort：获取的临时端口永远不在坏端口表里', async () => {
  const port = await new SafePort(new SafePortProbe().allocate).acquire('127.0.0.1');
  assert.ok(port > 0, `应拿到真实端口，实际 ${String(port)}`);
  assert.equal(SafePort.isBlocked(port), false, `${port} 不应是坏端口`);
});
