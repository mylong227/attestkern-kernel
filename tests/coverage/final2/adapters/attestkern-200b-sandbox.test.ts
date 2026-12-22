/**
 * cov-200b / sandbox 残余缺口：外联凭据拒绝、重定向 fail-closed，以及 Windows 退出清理。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { DangerousCommands } from '../../../../src/kernel/adapters/sandbox/dangerousCommands.ts';
import { EgressBlockedError } from '../../../../src/kernel/adapters/sandbox/egressBlockedError.ts';
import { NetworkEgressGuard } from '../../../../src/kernel/adapters/sandbox/networkEgressGuard.ts';
import { MacOsSeatbeltSandbox } from '../../../../src/kernel/adapters/sandbox/macosSeatbeltSandbox.ts';
import { SandboxExitCleanup } from '../../../../src/kernel/adapters/sandbox/sandboxExitCleanup.ts';
import { WindowsNativeSandbox } from '../../../../src/kernel/adapters/sandbox/windowsNativeSandbox.ts';

const publicGuard = (allowedHosts: readonly string[]): NetworkEgressGuard =>
  new NetworkEgressGuard({ allowedHosts, lookup: async () => ['93.184.216.34'] });

test('NetworkEgressGuard：URL 内嵌凭据即使主机在白名单也拒绝', () => {
  const guard = publicGuard(['example.com']);
  assert.throws(
    () => guard.assertAllowed('https://user:pass@example.com/'),
    (error: unknown) => error instanceof EgressBlockedError && /内嵌凭据/u.test(error.message),
  );
});

test('NetworkEgressGuard：非法 Location 透传响应；redirect=error 与跳数超限抛错', async () => {
  const guard = publicGuard(['example.com']);
  const invalidLocation: typeof fetch = async () =>
    new Response(null, { status: 302, headers: { location: 'http://[invalid' } });
  const passthrough = await guard.wrapFetch(invalidLocation)('http://example.com/');
  assert.equal(passthrough.status, 302);

  const validLocation: typeof fetch = async () =>
    new Response('x', { status: 302, headers: { location: 'http://example.com/next' } });
  await assert.rejects(
    guard.wrapFetch(validLocation)('http://example.com/', { redirect: 'error' }),
    /禁止继续重定向/u,
  );

  const loop: typeof fetch = async () =>
    new Response('x', { status: 302, headers: { location: 'http://example.com/loop' } });
  await assert.rejects(guard.wrapFetch(loop)('http://example.com/'), /禁止继续重定向/u);
});

const scriptOf = (command: string): string => {
  const script = /--command-file "([^"]+)"/u.exec(command)?.[1];
  assert.ok(script);
  return script;
};

test('两个沙箱后端共用一个退出监听，各自释放最后一个工件后注销', () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-sandbox-'));
  const events = new EventEmitter();
  const exitCleanup = new SandboxExitCleanup(events);
  const win = new WindowsNativeSandbox(directory, { platform: 'win32', locateCli: () => 'cli', exitCleanup });
  const mac = new MacOsSeatbeltSandbox(directory, exitCleanup);
  try {
    const first = scriptOf(win.wrapCommand('one', directory));
    const second = scriptOf(win.wrapCommand('two', directory));
    const profile = /sandbox-exec' '-f' '([^']+)'/u.exec(mac.wrapCommand('three', directory))?.[1];
    assert.ok(profile && existsSync(profile));
    assert.equal(events.listenerCount('exit'), 1);
    win.releaseWrappedCommand('one', directory);
    assert.equal(existsSync(first), false);
    assert.equal(existsSync(second), true);
    mac.releaseWrappedCommand('three', directory);
    assert.equal(events.listenerCount('exit'), 1);
    assert.equal(existsSync(profile), false);
    events.emit('exit');
    assert.equal(existsSync(second), false);
    assert.equal(events.emit('exit'), false);
    win.wrapCommand('four', directory);
    assert.equal(events.listenerCount('exit'), 1);
    win.dispose();
    assert.equal(events.listenerCount('exit'), 0);
  } finally {
    win.dispose();
    mac.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('DangerousCommands：转义形态在短语层未命中时仍走结构层旗标集判定', () => {
  const rules = new DangerousCommands();
  assert.notEqual(rules.match('r\\m -f -r /'), null);
  assert.equal(rules.match('ls -la'), null);
});

test('WindowsNativeSandbox：待清理文件已被删除时 exit 清理不抛', () => {
  const events = new EventEmitter();
  const win = new WindowsNativeSandbox(tmpdir(), {
    platform: 'win32', locateCli: () => 'cli', exitCleanup: new SandboxExitCleanup(events),
  });
  const file = scriptOf(win.wrapCommand('test', tmpdir()));
  rmSync(file);
  assert.doesNotThrow(() => events.emit('exit'));
  assert.equal(events.listenerCount('exit'), 0);
});
