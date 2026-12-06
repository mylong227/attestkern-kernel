/**
 * 覆盖补测：`processTreeKiller.ts`（进程树终止）与 `shellInvocation.ts`（调用形态）。
 *
 * 全部走注入缝：`spawn` / `exec` / `kill` 都是桩，**不真杀任何进程**；假子进程只记录 kill。
 */
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { test, vi } from 'vitest';

import { ProcessTreeKiller } from '../../../../src/kernel/adapters/tool/shell/processTreeKiller.ts';
import { ShellInvocation } from '../../../../src/kernel/adapters/tool/shell/shellInvocation.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';

class FakeChild {
  public pid: number | undefined = 4242;
  public readonly kill = vi.fn();
}

const asChild = (child: FakeChild): ChildProcess => child as unknown as ChildProcess;

class FakeKillerProcess extends EventEmitter {
  public readonly unref = vi.fn();
}

test('kill：无 pid ⇒ 只尝试单进程 kill；kill 抛错被吞', () => {
  const noPid = new FakeChild();
  noPid.pid = undefined;
  ProcessTreeKiller.kill(asChild(noPid), { platform: 'linux' });
  assert.equal(noPid.kill.mock.calls.length, 1);

  const throwing = new FakeChild();
  throwing.pid = undefined;
  throwing.kill.mockImplementation(() => {
    throw new Error('gone');
  });
  assert.doesNotThrow(() => ProcessTreeKiller.kill(asChild(throwing), { platform: 'linux' }));
});

test('kill（POSIX）：先杀进程组；失败回退单进程；再失败也静默', () => {
  const grouped = new FakeChild();
  const kill = vi.fn();
  ProcessTreeKiller.kill(asChild(grouped), { platform: 'linux', kill });
  assert.deepEqual(kill.mock.calls[0], [-4242, 'SIGKILL']);
  assert.equal(grouped.kill.mock.calls.length, 0);

  const fallback = new FakeChild();
  const failing = vi.fn(() => {
    throw new Error('ESRCH');
  });
  ProcessTreeKiller.kill(asChild(fallback), { platform: 'darwin', kill: failing });
  assert.equal(fallback.kill.mock.calls[0]?.[0], 'SIGKILL');

  const doubleFail = new FakeChild();
  doubleFail.kill.mockImplementation(() => {
    throw new Error('gone');
  });
  assert.doesNotThrow(() =>
    ProcessTreeKiller.kill(asChild(doubleFail), { platform: 'linux', kill: failing }),
  );
});

test('kill（Windows）：taskkill /T /F；error / 非零退出 / spawn 抛错都回退 SIGKILL', async () => {
  const child = new FakeChild();
  const spawned: FakeKillerProcess[] = [];
  const spawn = vi.fn(() => {
    const fake = new FakeKillerProcess();
    spawned.push(fake);
    return fake;
  });
  ProcessTreeKiller.kill(asChild(child), { platform: 'win32', spawn: spawn as never });
  assert.deepEqual(spawn.mock.calls[0], [
    'taskkill',
    ['/PID', '4242', '/T', '/F'],
    { stdio: 'ignore', windowsHide: true },
  ]);
  assert.equal(child.kill.mock.calls.length, 0);
  spawned[0]?.emit('exit', 0);
  assert.equal(child.kill.mock.calls.length, 0, '退出码 0 不回退');

  spawned[0]?.emit('error', new Error('ENOENT'));
  assert.equal(child.kill.mock.calls.length, 1);
  spawned[0]?.emit('exit', 1);
  assert.equal(child.kill.mock.calls.length, 2);

  // 回退 kill 自身抛错也必须静默（终止属收尾路径）。
  const throwingFallbackChild = new FakeChild();
  throwingFallbackChild.kill.mockImplementation(() => {
    throw new Error('already dead');
  });
  const secondSpawn = vi.fn(() => new FakeKillerProcess());
  ProcessTreeKiller.kill(asChild(throwingFallbackChild), { platform: 'win32', spawn: secondSpawn as never });
  const killerProcess = secondSpawn.mock.results[0]?.value as FakeKillerProcess;
  assert.doesNotThrow(() => killerProcess.emit('error', new Error('ENOENT')));

  const throwingChild = new FakeChild();
  const throwingSpawn = vi.fn(() => {
    throw new Error('spawn failed');
  });
  assert.doesNotThrow(() =>
    ProcessTreeKiller.kill(asChild(throwingChild), { platform: 'win32', spawn: throwingSpawn as never }),
  );
  assert.equal(throwingChild.kill.mock.calls.length, 1);
});

test('killPid（Windows）：同步 taskkill；失败静默', () => {
  const exec = vi.fn();
  ProcessTreeKiller.killPid(99, { platform: 'win32', exec: exec as never });
  assert.deepEqual(exec.mock.calls[0], [
    'taskkill',
    ['/PID', '99', '/T', '/F'],
    { stdio: 'ignore', timeout: 5_000 },
  ]);

  const failing = vi.fn(() => {
    throw new Error('denied');
  });
  assert.doesNotThrow(() => ProcessTreeKiller.killPid(99, { platform: 'win32', exec: failing as never }));
});

test('killPid（POSIX）：进程组失败回退单 pid；两者都失败静默', () => {
  const group = vi.fn();
  ProcessTreeKiller.killPid(7, { platform: 'linux', kill: group });
  assert.deepEqual(group.mock.calls[0], [-7, 'SIGKILL']);

  const fallback = vi.fn((pid: number) => {
    if (pid < 0) throw new Error('ESRCH');
  });
  ProcessTreeKiller.killPid(7, { platform: 'linux', kill: fallback as never });
  assert.deepEqual(fallback.mock.calls[1], [7, 'SIGKILL']);

  const doubleFail = vi.fn(() => {
    throw new Error('gone');
  });
  assert.doesNotThrow(() => ProcessTreeKiller.killPid(7, { platform: 'linux', kill: doubleFail }));
});

test('ShellInvocation.args：cmd 形态整体加引号（/d /s /c），POSIX 为 -c', () => {
  assert.deepEqual(ShellInvocation.args('cmd.exe', 'echo hi', 'win32'), ['/d', '/s', '/c', '"echo hi"']);
  assert.deepEqual(ShellInvocation.args('C:\\Windows\\System32\\cmd.exe', 'x', 'win32'), [
    '/d',
    '/s',
    '/c',
    '"x"',
  ]);
  assert.deepEqual(ShellInvocation.args('/bin/sh', 'echo hi', 'linux'), ['-c', 'echo hi']);
  // 平台非 win32 但 shell 是 cmd（显式全路径）同样走 cmd 形态。
  assert.deepEqual(ShellInvocation.args('C:/Windows/cmd.exe', 'x', 'linux'), ['/d', '/s', '/c', '"x"']);
});

test('ShellInvocation.needsVerbatimArgs：仅 cmd 形态为 true', () => {
  assert.equal(ShellInvocation.needsVerbatimArgs('cmd.exe', 'win32'), true);
  assert.equal(ShellInvocation.needsVerbatimArgs('/bin/bash', 'linux'), false);
  assert.equal(ShellInvocation.needsVerbatimArgs('cmd', 'linux'), true);
});

test('ShellInvocation.path：按平台派生（Windows 取 ComSpec 兜底 cmd.exe / 类 Unix 取 SHELL 兜底 /bin/sh）', () => {
  const path = ShellInvocation.path();
  assert.equal(typeof path, 'string');
  assert.equal(path.length > 0, true);
  if (process.platform === 'win32') {
    assert.match(path, /cmd/i);
    // ComSpec 缺失 ⇒ 约定兜底 cmd.exe。
    assert.equal(KernelEnv.withSnapshot({}, () => ShellInvocation.path()), 'cmd.exe');
  } else {
    assert.equal(KernelEnv.withSnapshot({}, () => ShellInvocation.path()), '/bin/sh');
    assert.equal(KernelEnv.withSnapshot({ SHELL: '/bin/zsh' }, () => ShellInvocation.path()), '/bin/zsh');
  }
});

test('ShellInvocation.ptyCommand：Windows 原生不可用 ⇒ 抛可读错误（fail-closed）', () => {
  assert.throws(
    () => ShellInvocation.ptyCommand('vim', 'win32', 'cmd.exe'),
    /PTY（tty）在当前平台不可用/,
  );
});

test('ShellInvocation.ptyCommand：POSIX ⇒ script -qec 包装，单引号按标准转义', () => {
  const plan = ShellInvocation.ptyCommand(`echo 'hi' && pwd`, 'linux', '/bin/bash');
  assert.deepEqual(plan, {
    bin: 'script',
    args: ['-qec', `/bin/bash -c 'echo '\\''hi'\\'' && pwd'`, '/dev/null'],
  });

  const nested = ShellInvocation.ptyCommand(`echo "a b"`, 'darwin', '/bin/zsh');
  assert.equal(nested.args[1], `/bin/zsh -c 'echo "a b"'`);
  assert.equal(nested.args[2], '/dev/null');
});
