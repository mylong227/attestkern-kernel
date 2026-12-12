/**
 * `LinuxBwrapSandbox` 覆盖率补测（wave4 / sandbox）。
 *
 * 不执行 bwrap：`which bwrap` 经 `node:child_process.execFileSync` 桩控制（成功/失败两态），
 * 命令构造（`dryRun` / `wrapCommand`）只断言 argv → 命令文本，不 spawn 任何进程。
 * 真实 `bwrap --ro-bind ... --unshare-net` 的隔离效果属 Linux 平台不可达路径，
 * 注入缝是 `execFileSync` 桩 + 返回的命令文本。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

const child = vi.hoisted(() => ({ execFileSync: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFileSync: child.execFileSync };
});

import type { SandboxAction } from '../../../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import { LinuxBwrapSandbox } from '../../../../src/kernel/adapters/sandbox/linuxBwrapSandbox.ts';
import { TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();

afterEach(() => {
  child.execFileSync.mockReset();
  workspaces.cleanup();
});

const actionOf = (kind: SandboxAction['kind'], target: string): SandboxAction => ({ kind, target });
const unknownAction = { kind: 'network', target: 'x' } as unknown as SandboxAction;

test('探测失败（which 抛错）：decide/check 一律 os 类拒绝，fail-closed', async () => {
  child.execFileSync.mockImplementation(() => {
    throw new Error('which: bwrap not found');
  });
  const sandbox = new LinuxBwrapSandbox('/ws');
  assert.equal(sandbox.name, 'linux-bwrap');
  const decided = sandbox.decide(actionOf('command', 'ls'));
  assert.equal(decided.allowed, false);
  assert.equal(decided.category, 'os');
  assert.match(String(decided.reason), /bwrap 不可用/u);
  assert.deepEqual(await sandbox.check(actionOf('file_read', '/etc/passwd')), decided);
});

test('探测成功：可用且结果缓存（decide/check 多次只 spawn 一次 which）', async () => {
  child.execFileSync.mockReturnValue(Buffer.from(''));
  const sandbox = new LinuxBwrapSandbox('/ws');
  assert.equal(sandbox.decide(actionOf('command', 'ls')).allowed, true);
  assert.equal(sandbox.decide(actionOf('file_read', '/etc/passwd')).allowed, true);
  assert.equal((await sandbox.check(actionOf('command', 'pwd'))).allowed, true);
  assert.equal(child.execFileSync.mock.calls.length, 1, '探测结果必须缓存');
  assert.deepEqual(child.execFileSync.mock.calls[0], ['which', ['bwrap'], { stdio: 'ignore' }]);
});

test('探测缓存是实例级的：两个实例各探测一次', () => {
  child.execFileSync.mockReturnValue(Buffer.from(''));
  new LinuxBwrapSandbox('/a').decide(actionOf('command', 'ls'));
  new LinuxBwrapSandbox('/b').decide(actionOf('command', 'ls'));
  assert.equal(child.execFileSync.mock.calls.length, 2);
});

test('可用时的受限策略：写限 workspace；读/命令放行；未知动作 other', async () => {
  child.execFileSync.mockReturnValue(Buffer.from(''));
  const workspace = workspaces.create('bwrap-policy');
  const sandbox = new LinuxBwrapSandbox(workspace);
  assert.deepEqual(sandbox.decide(actionOf('file_write', `${workspace}/a.txt`)), { allowed: true });
  const escape = sandbox.decide(actionOf('file_write', `${workspace}/../outside.txt`));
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

test('dryRun：只读根 + workspace 可写 bind + 断网 + 随父退出', () => {
  const sandbox = new LinuxBwrapSandbox('/ws');
  assert.deepEqual(sandbox.dryRun('sh', ['-c', 'id'], '/work'), [
    'bwrap',
    '--ro-bind',
    '/',
    '/',
    '--bind',
    '/work',
    '/work',
    '--unshare-net',
    '--die-with-parent',
    'sh',
    '-c',
    'id',
  ]);
});

test('wrapCommand：argv 还原成单引号命令文本（含特殊字符安全引用）', () => {
  const workspace = workspaces.create('linux-bwrap-wrap');
  const sandbox = new LinuxBwrapSandbox(workspace);
  const wrapped = sandbox.wrapCommand(`echo "it's ok"`, workspace);
  assert.equal(
    wrapped,
    `'bwrap' '--ro-bind' '/' '/' '--bind' '${workspace}' '${workspace}' '--unshare-net' '--die-with-parent' '/bin/sh' '-c' 'echo "it'\\''s ok"'`,
  );
});

test('wrapCommand：cwd 越界（不在沙箱根内）⇒ fail-closed', () => {
  const workspace = workspaces.create('linux-bwrap-outside');
  const sandbox = new LinuxBwrapSandbox(workspace);
  assert.throws(
    () => sandbox.wrapCommand('echo hi', '/work space'),
    /沙箱拒绝 cwd/u,
    '可写 bind 目标必须是构造期根（R4/p22-4）',
  );
});
