/**
 * cov-200b / sandbox 残余缺口：外联凭据拒绝、重定向 fail-closed，以及 Windows 退出清理。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { DangerousCommands } from '../../../../src/kernel/adapters/sandbox/dangerousCommands.ts';
import { EgressBlockedError } from '../../../../src/kernel/adapters/sandbox/egressBlockedError.ts';
import { NetworkEgressGuard } from '../../../../src/kernel/adapters/sandbox/networkEgressGuard.ts';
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

test('WindowsNativeSandbox：退出清理删除待清理命令文件（第二次调用复用已注册状态）', () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-sandbox-'));
  try {
    const script = join(directory, 'run.cmd');
    writeFileSync(script, '@echo off\n');
    const internals = WindowsNativeSandbox as unknown as {
      trackScript(path: string): void;
      cleanupPendingScripts(): void;
    };
    internals.trackScript(script);
    internals.trackScript(script);
    internals.cleanupPendingScripts();
    assert.equal(existsSync(script), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('DangerousCommands：转义形态在短语层未命中时仍走结构层旗标集判定', () => {
  const rules = new DangerousCommands();
  assert.notEqual(rules.match('r\\m -f -r /'), null);
  assert.equal(rules.match('ls -la'), null);
});

test('WindowsNativeSandbox：待清理文件已被删除时 exit 清理不抛', () => {
  const internals = WindowsNativeSandbox as unknown as {
    trackScript(path: string): void;
    cleanupPendingScripts(): void;
  };
  internals.trackScript(join(tmpdir(), 'attestkern-200b-missing-script.cmd'));
  internals.cleanupPendingScripts();
});
