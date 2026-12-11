/**
 * `LinuxUnshareSandbox` 覆盖率补测（wave4 / sandbox）。
 *
 * 不执行 unshare：平台判定（非 Linux 恒 false）与 `which unshare` 都经注入缝控制——
 * 平台用 `ProcessPlatform` 改写，`which` 用 `node:child_process.execFileSync` 桩。
 * `dryRun` / `wrapCommand` 只产出命令文本；真实命名空间隔离属 Linux 平台不可达路径。
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

const child = vi.hoisted(() => ({ execFileSync: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFileSync: child.execFileSync };
});

import type { SandboxAction } from '../../../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import { LinuxUnshareSandbox } from '../../../../src/kernel/adapters/sandbox/linuxUnshareSandbox.ts';
import { ProcessPlatform, TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();

afterEach(() => {
  child.execFileSync.mockReset();
  workspaces.cleanup();
});

const actionOf = (kind: SandboxAction['kind'], target: string): SandboxAction => ({ kind, target });
const unknownAction = { kind: 'network', target: 'x' } as unknown as SandboxAction;

test('非 Linux：不 spawn、decide/check 一律 os 类拒绝', async () => {
  const restore = ProcessPlatform.override('darwin');
  try {
    const sandbox = new LinuxUnshareSandbox('/ws');
    assert.equal(sandbox.name, 'linux-unshare');
    const decided = sandbox.decide(actionOf('command', 'ls'));
    assert.equal(decided.allowed, false);
    assert.equal(decided.category, 'os');
    assert.match(String(decided.reason), /非 Linux 或缺少 unshare/u);
    assert.deepEqual(await sandbox.check(actionOf('command', 'ls')), decided);
    assert.equal(child.execFileSync.mock.calls.length, 0, '非 Linux 不应 spawn which');
  } finally {
    restore();
  }
});

test('Linux + which 失败：fail-closed（同步/异步同策略）', async () => {
  child.execFileSync.mockImplementation(() => {
    throw new Error('which: unshare not found');
  });
  const restore = ProcessPlatform.override('linux');
  try {
    const sandbox = new LinuxUnshareSandbox('/ws');
    const denied = sandbox.decide(actionOf('file_read', '/etc/hosts'));
    assert.equal(denied.allowed, false);
    assert.equal(denied.category, 'os');
    const deniedAsync = await sandbox.check(actionOf('file_read', '/etc/hosts'));
    assert.equal(deniedAsync.allowed, false);
    assert.equal(deniedAsync.category, 'os');
    assert.equal(child.execFileSync.mock.calls.length, 1, '探测结果必须缓存');
    assert.deepEqual(child.execFileSync.mock.calls[0], ['which', ['unshare'], { stdio: 'ignore' }]);
  } finally {
    restore();
  }
});

test('Linux + which 成功：可用且缓存；写限 workspace、读/命令放行、未知动作拒绝', async () => {
  child.execFileSync.mockReturnValue(Buffer.from(''));
  const workspace = workspaces.create('unshare-policy');
  const restore = ProcessPlatform.override('linux');
  try {
    const sandbox = new LinuxUnshareSandbox(workspace);
    assert.equal(sandbox.decide(actionOf('file_write', join(workspace, 'a.txt'))).allowed, true);
    const escape = sandbox.decide(actionOf('file_write', join(workspace, '..', 'x.txt')));
    assert.equal(escape.allowed, false);
    assert.equal(escape.category, 'path');
    assert.match(String(escape.reason), /门禁层策略/u);
    assert.deepEqual(await sandbox.check(actionOf('file_read', '/etc/hosts')), { allowed: true });
    assert.deepEqual(await sandbox.check(actionOf('command', 'uname -a')), { allowed: true });
    const unknown = await sandbox.check(unknownAction);
    assert.equal(unknown.allowed, false);
    assert.equal(unknown.category, 'other');
    assert.match(String(unknown.reason), /未知动作/u);
    assert.equal(child.execFileSync.mock.calls.length, 1);
  } finally {
    restore();
  }
});

test('dryRun：网络/挂载/用户命名空间 + 隐藏宿主进程表', () => {
  const sandbox = new LinuxUnshareSandbox('/ws');
  assert.deepEqual(sandbox.dryRun('sh', ['-c', 'id'], '/ws'), [
    'unshare',
    '-rmn',
    '--map-root-user',
    '--mount-proc',
    '--',
    'sh',
    '-c',
    'id',
  ]);
});

test('wrapCommand：argv 还原为单引号命令文本', () => {
  const sandbox = new LinuxUnshareSandbox('/ws');
  assert.equal(
    sandbox.wrapCommand('echo hi', '/ws'),
    `'unshare' '-rmn' '--map-root-user' '--mount-proc' '--' '/bin/sh' '-c' 'echo hi'`,
  );
});
