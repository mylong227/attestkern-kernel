/**
 * `WslBwrapSandbox` 覆盖率补测（wave4 / sandbox）。
 *
 * 不执行 wsl.exe/bwrap：`available()` 的 `wsl.exe -e which bwrap` 经
 * `node:child_process.execFileSync` 桩控制（成功/失败 + 缓存），`wrapCommand` 只断言
 * 「Windows 路径 → WSL 路径」与 base64 单参数传输，绝不 spawn。
 * 真实 WSL utility VM 内的隔离效果属平台不可达路径；注入缝是 `execFileSync` 桩。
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
import { WslBwrapSandbox } from '../../../../src/kernel/adapters/sandbox/wslBwrapSandbox.ts';
import { TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();

afterEach(() => {
  child.execFileSync.mockReset();
  workspaces.cleanup();
});

const actionOf = (kind: SandboxAction['kind'], target: string): SandboxAction => ({ kind, target });
const unknownAction = { kind: 'network', target: 'x' } as unknown as SandboxAction;

test('探测失败：fail-closed（不回退 policy 冒充隔离），且错误可行动', async () => {
  child.execFileSync.mockImplementation(() => {
    throw new Error('wsl.exe not found');
  });
  const sandbox = new WslBwrapSandbox('/ws');
  assert.equal(sandbox.name, 'wsl-bwrap');
  assert.equal(sandbox.available(), false);
  const decided = await sandbox.check(actionOf('command', 'ls'));
  assert.equal(decided.allowed, false);
  assert.equal(decided.category, 'os');
  assert.match(String(decided.reason), /WSL2\/bwrap 不可用/u);
  assert.match(String(decided.reason), /不会回退/u);
});

test('探测成功：available 缓存（多次 check 只探测一次）', async () => {
  child.execFileSync.mockReturnValue(Buffer.from(''));
  const sandbox = new WslBwrapSandbox('/ws');
  assert.equal(sandbox.available(), true);
  await sandbox.check(actionOf('command', 'ls'));
  await sandbox.check(actionOf('file_read', '/etc/hosts'));
  assert.equal(child.execFileSync.mock.calls.length, 1);
  assert.deepEqual(child.execFileSync.mock.calls[0], [
    'wsl.exe',
    ['-e', 'which', 'bwrap'],
    { stdio: 'ignore', timeout: 5000 },
  ]);
});

test('可用时的受限策略：写限 workspace、读/命令放行、未知动作 other', async () => {
  child.execFileSync.mockReturnValue(Buffer.from(''));
  const workspace = workspaces.create('wsl-policy');
  const sandbox = new WslBwrapSandbox(workspace);
  assert.deepEqual(await sandbox.check(actionOf('file_write', join(workspace, 'a.txt'))), {
    allowed: true,
  });
  const escape = await sandbox.check(actionOf('file_write', join(workspace, '..', 'x.txt')));
  assert.equal(escape.allowed, false);
  assert.equal(escape.category, 'path');
  assert.match(String(escape.reason), /写操作仅限 workspace/u);
  assert.deepEqual(await sandbox.check(actionOf('file_read', '/etc/hosts')), { allowed: true });
  assert.deepEqual(await sandbox.check(actionOf('command', 'uname -a')), { allowed: true });
  const unknown = await sandbox.check(unknownAction);
  assert.equal(unknown.allowed, false);
  assert.equal(unknown.category, 'other');
  assert.match(String(unknown.reason), /未知动作/u);
});

test('wrapCommand：Windows 路径翻译成 /mnt/<drive>，命令原文 base64 单参数传输', () => {
  const sandbox = new WslBwrapSandbox('D:\\work dir\\proj');
  const command = `echo "a b" && touch x; echo %PATH%`;
  const wrapped = sandbox.wrapCommand(command, 'D:\\work dir\\proj');
  assert.ok(wrapped.startsWith('wsl.exe -e bwrap --ro-bind / / --bind '), wrapped);
  assert.ok(wrapped.includes('"/mnt/d/work dir/proj" "/mnt/d/work dir/proj"'), wrapped);
  assert.ok(wrapped.includes('--unshare-net --die-with-parent /bin/sh -c '), wrapped);
  const encoded = /"echo ([A-Za-z0-9+/=]+)\|base64 -d\|sh"/u.exec(wrapped);
  assert.ok(encoded !== null, wrapped);
  assert.equal(Buffer.from(encoded[1] as string, 'base64').toString('utf8'), command);
  assert.equal(wrapped.includes(command), false, '命令原文不得进入 cmd.exe 命令行');
});

test('toLinuxPath：盘符小写化、反斜杠归一；已是 POSIX 路径则只做反斜杠替换', () => {
  assert.equal(WslBwrapSandbox.toLinuxPath('D:\\work\\a'), '/mnt/d/work/a');
  assert.equal(WslBwrapSandbox.toLinuxPath('E:/x/y'), '/mnt/e/x/y');
  assert.equal(WslBwrapSandbox.toLinuxPath('C:\\'), '/mnt/c/');
  assert.equal(WslBwrapSandbox.toLinuxPath('/already/posix'), '/already/posix');
  assert.equal(WslBwrapSandbox.toLinuxPath('relative\\path'), 'relative/path');
});

test('wrapCommand：无空格的 WSL 路径原样传递（不额外加引号）', () => {
  const sandbox = new WslBwrapSandbox('D:\\proj');
  const wrapped = sandbox.wrapCommand('ls', 'D:\\proj');
  assert.ok(wrapped.includes('--bind /mnt/d/proj /mnt/d/proj'), wrapped);
});
