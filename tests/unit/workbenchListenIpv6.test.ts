/**
 * 工作台监听收口（R4/p08-2）：
 *
 *  1. `listen()` 成功后必须摘掉 error/listening 两个一次性监听器（旧实现残留 `once('error', reject)`，
 *     把首个运行期 server error 吞进已 settled 的 promise —— 不落日志、服务静默不再接受连接）；
 *  2. IPv6 绑定的 `host`/`url` 必须带方括号（旧实现拼出 `http://::1:<port>/health`，不是合法 URL）。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { httpProbe } from '../fixtures/httpServerProbe.ts';
vi.mock('node:http', async () => (await import('../fixtures/httpServerProbe.ts')).httpProbe.module);

import { WorkbenchServer } from '../../src/kernel/workbench/workbenchServer.ts';
import { WorkbenchHub } from '../../src/kernel/workbench/workbenchHub.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';

const serverOf = (host: string): WorkbenchServer =>
  WorkbenchServer.create({
    storage: new MemoryStorage(),
    hub: new WorkbenchHub(),
    http: { host, port: 0 },
  });

test('R4/p08-2：IPv6 绑定的 host/url 带方括号且可被 new URL 解析', async () => {
  const server = serverOf('::1');
  try {
    const address = await server.listen();
    assert.equal(address.host, '[::1]', 'host 必须可直接拼 host:port');
    assert.equal(
      address.url,
      `http://[::1]:${String(address.port)}/health`,
      '旧实现产出 http://::1:<port>/health（非法 URL）',
    );
    assert.equal(new URL(address.url).hostname, '[::1]');
  } finally {
    await server.close();
  }
});

test('R4/p08-2：listen 成功后不残留一次性监听器；运行期 error 不再被吞', async () => {
  const server = serverOf('127.0.0.1');
  try {
    const http = httpProbe.server;
    const baselineListening = http.listenerCount('listening');
    const baselineError = http.listenerCount('error');
    await server.listen();
    assert.equal(
      http.listenerCount('listening'),
      baselineListening,
      'listen 的一次性 listening 监听器必须摘除',
    );
    assert.equal(
      http.listenerCount('error'),
      baselineError,
      'listen 的 once(error, reject) 必须摘除（旧实现残留，会把首个运行期错误吞进已 settled 的 promise）',
    );
    // 运行期错误不得抛（无监听器时 Node 会把它升级为 uncaughtException）。
    assert.doesNotThrow(() => http.emit('error', new Error('accept 期 EMFILE')));
  } finally {
    await server.close();
  }
});

test('R4/p08-2：端口冲突时仍以结构化错误拒绝（错误不被吞）', async () => {
  const first = serverOf('127.0.0.1');
  const conflicting = serverOf('127.0.0.1');
  try {
    const address = await first.listen();
    const occupied = WorkbenchServer.create({
      storage: new MemoryStorage(),
      hub: new WorkbenchHub(),
      http: { host: '127.0.0.1', port: address.port },
    });
    await assert.rejects(() => occupied.listen(), /监听/u);
    await occupied.close();
  } finally {
    await first.close();
    await conflicting.close();
  }
});
