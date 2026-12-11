/**
 * `MacOsSeatbeltSandbox` 覆盖率补测（wave4 / sandbox）。
 *
 * 关键纪律：**不执行 sandbox-exec**。`hasSandboxExec()` 通过 `node:child_process.execFileSync`
 * 桩控制（本机是 win32，真实平台分支 + `which` 分支都要覆盖），`process.platform` 用
 * `ProcessPlatform` 临时改写并在 finally 还原。profile 生命周期（每命令唯一目录、0600、
 * cleanup、构造期清扫）用真实临时文件验证——那是纯文件系统行为，不是 OS 沙箱执行。
 *
 * 平台不可达：真实 `sandbox-exec -f profile /bin/sh -c ...` 的**执行**结果（seccomp/SBPL
 * 实际生效与否）在非 macOS 上无法验证；本类也不 spawn，只产出命令文本，故该层不可达，
 * 注入缝是 `execFileSync` 桩 + `dryRun()`/`wrapCommand()` 返回的命令文本。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

const child = vi.hoisted(() => ({ execFileSync: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFileSync: child.execFileSync };
});

import type { SandboxAction } from '../../../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import { MacOsSeatbeltSandbox } from '../../../../src/kernel/adapters/sandbox/macosSeatbeltSandbox.ts';
import { ProcessPlatform, TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();

afterEach(() => {
  child.execFileSync.mockReset();
  workspaces.cleanup();
});

/** 裁决动作（未知 kind 单独 cast，覆盖 switch default）。 */
const actionOf = (kind: SandboxAction['kind'], target: string): SandboxAction => ({ kind, target });
const unknownAction = { kind: 'process', target: '/' } as unknown as SandboxAction;

/** 从包装命令中取出 profile 路径（PosixShell 逐项单引号）。 */
const profilePathOf = (wrapped: string): string => {
  const matched = /'sandbox-exec' '-f' '([^']+)'/u.exec(wrapped);
  assert.ok(matched !== null, `包装命令里没有 -f profile：${wrapped}`);
  return matched[1] as string;
};

test('非 darwin 平台：不 spawn、isAvailable=false、check/decide 一律 os 类拒绝', async () => {
  const restore = ProcessPlatform.override('win32');
  try {
    const sandbox = new MacOsSeatbeltSandbox('/ws');
    assert.equal(sandbox.name, 'macos-seatbelt');
    assert.equal(sandbox.isAvailable(), false);
    const decided = sandbox.decide(actionOf('command', 'ls'));
    assert.equal(decided.allowed, false);
    assert.equal(decided.category, 'os');
    assert.match(String(decided.reason), /sandbox-exec 不可用/u);
    assert.deepEqual(await sandbox.check(actionOf('file_write', '/ws/a')), decided);
    assert.equal(child.execFileSync.mock.calls.length, 0, '非 macOS 不应 spawn which');
  } finally {
    restore();
  }
});

test('darwin + which 成功：可用，探测结果缓存（只 spawn 一次）', async () => {
  child.execFileSync.mockReturnValue(Buffer.from(''));
  const restore = ProcessPlatform.override('darwin');
  try {
    const sandbox = new MacOsSeatbeltSandbox('/ws');
    assert.equal(sandbox.isAvailable(), true);
    assert.equal(sandbox.isAvailable(), true);
    assert.equal(sandbox.decide(actionOf('command', 'ls')).allowed, true);
    assert.equal(child.execFileSync.mock.calls.length, 1, '探测必须缓存，不能每动作 spawn');
    assert.deepEqual(child.execFileSync.mock.calls[0], ['which', ['sandbox-exec'], { stdio: 'ignore' }]);
  } finally {
    restore();
  }
});

test('darwin + which 失败：fail-closed（不谎称已隔离）', async () => {
  child.execFileSync.mockImplementation(() => {
    throw new Error('which: not found');
  });
  const restore = ProcessPlatform.override('darwin');
  try {
    const sandbox = new MacOsSeatbeltSandbox('/ws');
    assert.equal(sandbox.isAvailable(), false);
    const denied = sandbox.decide(actionOf('file_read', '/etc/passwd'));
    assert.equal(denied.allowed, false);
    assert.equal(denied.category, 'os');
    assert.equal(child.execFileSync.mock.calls.length, 1);
  } finally {
    restore();
  }
});

test('可用时的受限策略：写限 workspace、读/命令放行、未知动作 other', async () => {
  child.execFileSync.mockReturnValue(Buffer.from(''));
  const workspace = workspaces.create('seatbelt-policy');
  const restore = ProcessPlatform.override('darwin');
  try {
    const sandbox = new MacOsSeatbeltSandbox(workspace);
    assert.deepEqual(sandbox.decide(actionOf('file_write', join(workspace, 'ok.txt'))), {
      allowed: true,
    });
    const escape = await sandbox.check(actionOf('file_write', join(workspace, '..', 'evil.txt')));
    assert.equal(escape.allowed, false);
    assert.equal(escape.category, 'path');
    assert.match(String(escape.reason), /写操作仅限 workspace/u);
    assert.deepEqual(await sandbox.check(actionOf('file_read', '/etc/passwd')), { allowed: true });
    assert.deepEqual(await sandbox.check(actionOf('command', 'ls')), { allowed: true });
    const unknown = sandbox.decide(unknownAction);
    assert.equal(unknown.allowed, false);
    assert.equal(unknown.category, 'other');
    assert.match(String(unknown.reason), /未知动作/u);
  } finally {
    restore();
  }
});

test('escapeSbplString 只转义反斜杠与双引号（阻断 SBPL 规则注入）', () => {
  const sandbox = new MacOsSeatbeltSandbox('/ws');
  assert.equal(sandbox.escapeSbplString('/plain/path'), '/plain/path');
  assert.equal(sandbox.escapeSbplString('/a\\b'), '/a\\\\b');
  const injected = '/x/ev") (allow network-outbound)';
  const escaped = sandbox.escapeSbplString(injected);
  assert.equal(escaped, '/x/ev\\") (allow network-outbound)');
  assert.equal(/(?<!\\)"/u.test(escaped), false, '不得留下未转义的双引号');
});

test('profileText：deny default 基线 + 只读根 + workspace 读写 + 禁网络出站', () => {
  const sandbox = new MacOsSeatbeltSandbox('/ws');
  const profile = sandbox.profileText('/work space');
  const lines = profile.split('\n');
  assert.deepEqual(lines, [
    '(version 1)',
    '(deny default)',
    '(allow process*)',
    '(allow file-read* (subpath "/"))',
    '(allow file-read* file-write* (subpath "/work space"))',
    '(deny network-outbound)',
    '(allow network-outbound (local ip))',
  ]);
});

test('dryRun：默认 profile 在 OS 临时目录（工作区外），可显式覆盖路径', () => {
  const sandbox = new MacOsSeatbeltSandbox('/ws');
  assert.deepEqual(sandbox.dryRun('/bin/ls', ['-la'], '/ws'), [
    'sandbox-exec',
    '-f',
    join(tmpdir(), 'attestkern-seatbelt-', 'profile.sb'),
    '/bin/ls',
    '-la',
  ]);
  assert.deepEqual(sandbox.dryRun('/bin/ls', [], '/ws', '/tmp/custom.sb'), [
    'sandbox-exec',
    '-f',
    '/tmp/custom.sb',
    '/bin/ls',
  ]);
});

test('wrapCommand：每条命令独立 0600 profile，cleanup 成组删除且幂等', () => {
  const workspace = workspaces.create('seatbelt-wrap');
  const sandbox = new MacOsSeatbeltSandbox(workspace);
  const first = profilePathOf(sandbox.wrapCommand('echo one', workspace));
  const second = profilePathOf(sandbox.wrapCommand('echo two', workspace));
  try {
    assert.notEqual(first, second);
    assert.notEqual(dirname(first), dirname(second));
    for (const profilePath of [first, second]) {
      assert.equal(existsSync(profilePath), true);
      assert.equal(statSync(profilePath).isFile(), true);
      if (process.platform !== 'win32') {
        assert.equal(statSync(profilePath).mode & 0o777, 0o600);
      }
      assert.ok(readFileSync(profilePath, 'utf8').includes('(deny network-outbound)'));
    }
    sandbox.cleanup();
    for (const profilePath of [first, second]) {
      assert.equal(existsSync(dirname(profilePath)), false, `cleanup 必须删目录：${profilePath}`);
    }
    sandbox.cleanup();
    assert.equal(existsSync(dirname(first)), false);
  } finally {
    sandbox.cleanup();
  }
});

test('构造期清扫：删除 >1h 的 attestkern-seatbelt-* 目录，保留新鲜目录与非目录文件', () => {
  const root = tmpdir();
  const stamp = `${process.pid}-${Date.now()}`;
  const stale = join(root, `attestkern-seatbelt-stale-${stamp}`);
  const fresh = join(root, `attestkern-seatbelt-fresh-${stamp}`);
  const prefixFile = join(root, `attestkern-seatbelt-file-${stamp}`);
  const unrelated = join(root, `attestkern-cov-m-unrelated-${stamp}`);
  mkdirSync(stale);
  mkdirSync(fresh);
  mkdirSync(unrelated);
  workspaces.file(root, `attestkern-seatbelt-file-${stamp}`, 'x');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(stale, old, old);
  try {
    new MacOsSeatbeltSandbox('/ws');
    assert.equal(existsSync(stale), false, '陈旧 profile 目录应被清扫');
    assert.equal(existsSync(fresh), true, '新鲜目录不得被误删');
    assert.equal(existsSync(prefixFile), true, '非目录条目不得被删');
    assert.equal(existsSync(unrelated), true, '无前缀目录不得被删');
    new MacOsSeatbeltSandbox('/ws');
    assert.equal(existsSync(fresh), true);
  } finally {
    for (const path of [stale, fresh, prefixFile, unrelated]) {
      rmSync(path, { recursive: true, force: true });
    }
  }
});

test('rescope：换根后依旧非 darwin fail-closed，且 name 不变', async () => {
  const restore = ProcessPlatform.override('win32');
  try {
    const sandbox = new MacOsSeatbeltSandbox('/parent');
    const scoped = sandbox.rescope('/child');
    assert.notEqual(scoped, sandbox);
    assert.equal(scoped.name, 'macos-seatbelt');
    const denied = await scoped.check(actionOf('command', 'ls'));
    assert.equal(denied.allowed, false);
    assert.equal(denied.category, 'os');
  } finally {
    restore();
  }
});
