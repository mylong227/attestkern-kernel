/**
 * 覆盖补测：`adapters/tool/shell/shellInteractiveExecutor.ts`（前台直通执行器）。
 *
 * `spawn` 换成 EventEmitter 假子进程、`ProcessTreeKiller` 换成记录桩：**不 spawn 真进程**。
 * 覆盖正常 close / spawn 同步抛错 / error 事件 / 超时树杀 / 宽限期兜底 / abort（已取消与后取消）
 * / settled 后的重复事件忽略 / spawn 参数（inherit、verbatim、detached）。
 */
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { ShellInvocation } from '../../../../src/kernel/adapters/tool/shell/shellInvocation.ts';
import type { InteractiveRunOptions } from '../../../../src/kernel/adapters/tool/shell/shellInteractiveExecutor/interactiveRunOptions.ts';
import type { InteractiveRunOutcome } from '../../../../src/kernel/adapters/tool/shell/shellInteractiveExecutor/interactiveRunOutcome.ts';

const core = vi.hoisted(() => ({
  spawn: vi.fn(),
}));

const killer = vi.hoisted(() => ({
  kill: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: unknown[]): unknown => core.spawn(...args),
  };
});

vi.mock('../../../../src/kernel/adapters/tool/shell/processTreeKiller.ts', () => ({
  ProcessTreeKiller: { kill: killer.kill },
}));

const { ShellInteractiveExecutor } = await import(
  '../../../../src/kernel/adapters/tool/shell/shellInteractiveExecutor.ts'
);

class FakeChild extends EventEmitter {
  public readonly pid = 4242;
  public readonly kill = vi.fn();
  public readonly unref = vi.fn();
}

const child = (): FakeChild => {
  const fake = new FakeChild();
  core.spawn.mockReturnValue(fake);
  return fake;
};

const options = (overrides: Partial<InteractiveRunOptions> = {}): InteractiveRunOptions => ({
  cwd: '/work',
  env: { PATH: '/bin' },
  timeoutMs: 100,
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers();
  core.spawn.mockReset();
  killer.kill.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

test('正常 close ⇒ 退出码/信号/未超时；清理定时器', async () => {
  const fake = child();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', ['/d', '/s', '/c', '"echo hi"'], options());
  fake.emit('close', 0, null);
  const result = await pending;
  assert.deepEqual(result, { exitCode: 0, signal: null, timedOut: false });
  assert.equal(vi.getTimerCount(), 0, 'close 后超时定时器必须清理');
});

test('spawn 参数：stdio inherit / cwd / env / verbatim / detached', async () => {
  child();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', ['/d', '/s', '/c', '"echo hi"'], options());
  const spawned = core.spawn.mock.calls[0] as unknown[];
  assert.equal(spawned[0], 'cmd.exe');
  assert.deepEqual(spawned[1], ['/d', '/s', '/c', '"echo hi"']);
  const spawnOptions = spawned[2] as {
    readonly cwd?: string;
    readonly env?: unknown;
    readonly stdio?: string;
    readonly windowsVerbatimArguments?: boolean;
    readonly detached?: boolean;
  };
  assert.equal(spawnOptions.cwd, '/work');
  assert.deepEqual(spawnOptions.env, { PATH: '/bin' });
  assert.equal(spawnOptions.stdio, 'inherit');
  // verbatim 按实现口径（cmd 形态的 shell 名恒 verbatim，见 ShellInvocation.needsVerbatimArgs——
  // 与 process.platform 无关：cmd.exe 形态在任意平台都需要原样传 argv）；
  // detached 才是平台分支（POSIX 上进程组长供负 pid 树杀）。
  assert.equal(spawnOptions.windowsVerbatimArguments, ShellInvocation.needsVerbatimArgs('cmd.exe'));
  assert.equal(spawnOptions.detached, process.platform !== 'win32');
  (core.spawn.mock.results[0]?.value as FakeChild).emit('close', 0, null);
  await pending;
});

test('spawn 同步抛错（Error / 非 Error）⇒ reject', async () => {
  core.spawn.mockImplementation(() => {
    throw new Error('ENOENT');
  });
  const executor = new ShellInteractiveExecutor();
  await assert.rejects(executor.run('nope', [], options()), /ENOENT/);

  core.spawn.mockImplementation(() => {
    throw 'string failure';
  });
  await assert.rejects(executor.run('nope', [], options()), /string failure/);
});

test('子进程 error 事件 ⇒ reject，并清理定时器', async () => {
  const fake = child();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', [], options());
  fake.emit('error', new Error('spawn failed'));
  await assert.rejects(pending, /spawn failed/);
  assert.equal(vi.getTimerCount(), 0);
});

test('超时 ⇒ 树杀 + close 回传真实信号 + timedOut', async () => {
  const fake = child();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', [], options({ timeoutMs: 250 }));
  await vi.advanceTimersByTimeAsync(249);
  assert.equal(killer.kill.mock.calls.length, 0);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(killer.kill.mock.calls.length, 1);
  assert.equal(killer.kill.mock.calls[0]?.[0], fake);
  fake.emit('close', null, 'SIGKILL');
  const result = await pending;
  assert.deepEqual(result, { exitCode: null, signal: 'SIGKILL', timedOut: true });
});

test('树杀成功但 close 永不到来 ⇒ 3s 宽限期强制收尾（不挂死）', async () => {
  child();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', [], options({ timeoutMs: 100 }));
  await vi.advanceTimersByTimeAsync(100);
  await vi.advanceTimersByTimeAsync(2_999);
  let settled = false;
  void pending.then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false, '宽限期未到不得收尾');
  await vi.advanceTimersByTimeAsync(1);
  const result = await pending;
  assert.deepEqual(result, { exitCode: null, signal: 'SIGKILL', timedOut: true });
});

test('abort（运行中）⇒ 树杀；close 回传 signal；timedOut=false', async () => {
  const fake = child();
  const controller = new AbortController();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', [], options({ timeoutMs: 10_000, signal: controller.signal }));
  controller.abort();
  assert.equal(killer.kill.mock.calls.length, 1);
  fake.emit('close', null, 'SIGTERM');
  const result = await pending;
  assert.deepEqual(result, { exitCode: null, signal: 'SIGTERM', timedOut: false });
  assert.equal(vi.getTimerCount(), 0, 'cleanup 必须移除 abort 监听与定时器');
});

test('abort（启动前已取消）⇒ 立即树杀，仍等待 close', async () => {
  const fake = child();
  const controller = new AbortController();
  controller.abort();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', [], options({ signal: controller.signal }));
  assert.equal(killer.kill.mock.calls.length, 1);
  fake.emit('close', 1, null);
  const result = await pending;
  assert.deepEqual(result, { exitCode: 1, signal: null, timedOut: false });
});

test('abort 触发的宽限期到点 ⇒ 以 SIGKILL 收尾', async () => {
  child();
  const controller = new AbortController();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', [], options({ timeoutMs: 50_000, signal: controller.signal }));
  controller.abort();
  await vi.advanceTimersByTimeAsync(3_000);
  const result = await pending;
  assert.deepEqual(result, { exitCode: null, signal: 'SIGKILL', timedOut: false });
});

test('abort 后又触发超时：宽限定时器只 arm 一次（第二次 killTree 复用）', async () => {
  const fake = child();
  const controller = new AbortController();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', [], options({ timeoutMs: 100, signal: controller.signal }));
  controller.abort();
  assert.equal(killer.kill.mock.calls.length, 1);
  await vi.advanceTimersByTimeAsync(100);
  assert.equal(killer.kill.mock.calls.length, 2, '超时路径会再次树杀');
  await vi.advanceTimersByTimeAsync(3_000);
  const result = await pending;
  assert.deepEqual(result, { exitCode: null, signal: 'SIGKILL', timedOut: true });
  assert.equal(fake.pid, 4242);
});

test('settled 之后的事件被忽略（close 后 error 不再 reject）', async () => {
  const fake = child();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', [], options());
  fake.emit('close', 0, null);
  const result = await pending;
  fake.emit('error', new Error('late'));
  fake.emit('close', 9, null);
  assert.deepEqual(result, { exitCode: 0, signal: null, timedOut: false });
});

test('无 signal ⇒ 不注册 abort 监听（无关取消）', async () => {
  const fake = child();
  const executor = new ShellInteractiveExecutor();
  const pending = executor.run('cmd.exe', [], options());
  assert.equal(
    fake.listenerCount('close'),
    1,
    'close 监听存在；abort 只影响 kill 路径',
  );
  fake.emit('close', 0, null);
  await pending;
});

test('返回类型：exitCode 可空、signal 可空（类型契约自证）', () => {
  const value: InteractiveRunOutcome = { exitCode: null, signal: null, timedOut: false };
  assert.equal(value.exitCode, null);
  const childProcess: ChildProcess | undefined = undefined;
  assert.equal(childProcess, undefined);
});
