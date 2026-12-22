/**
 * 覆盖补测：`adapters/tool/shell/shellProcessRunner.ts`（管道执行器）。
 *
 * `spawn` 换成 EventEmitter 假子进程（stderr/stdout 也是假流），`killTree` 注入计数桩：
 * **不 spawn 真进程**。覆盖正常 close / 超时 / 输出超限 / abort（运行中与启动前）/
 * 宽限期兜底 / error 事件 / 已收尾后事件忽略 / PTY 形态 / 参数装配。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, test, vi } from 'vitest';

const core = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: unknown[]): unknown => core.spawn(...args) };
});

const { ShellProcessRunner } = await import(
  '../../../../src/kernel/adapters/tool/shell/shellProcessRunner.ts'
);
import type { ShellRunOptions } from '../../../../src/kernel/adapters/tool/shell/shellProcessRunner/shellRunOptions.ts';
import type { ShellRunOutcome } from '../../../../src/kernel/adapters/tool/shell/shellProcessRunner/shellRunOutcome.ts';

class FakeStream extends EventEmitter {
  public send(chunk: Buffer | string): void {
    this.emit('data', chunk);
  }
}

class FakeChild extends EventEmitter {
  public readonly stdout = new FakeStream();
  public readonly stderr = new FakeStream();
}

const nextChild = (): FakeChild => {
  const child = new FakeChild();
  core.spawn.mockReturnValueOnce(child);
  return child;
};

const optionsOf = (overrides: Partial<ShellRunOptions> = {}): ShellRunOptions => ({
  cwd: process.cwd(),
  env: { PATH: process.env['PATH'] ?? '' },
  timeoutMs: 10_000,
  maxBufferBytes: 1024,
  ...overrides,
});

beforeEach(() => {
  core.spawn.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

test('正常 close：收集 stdout/stderr 原始字节、回传退出码；清理超时定时器', async () => {
  const child = nextChild();
  const killTree = vi.fn();
  const runner = new ShellProcessRunner(killTree);
  const pending = runner.run('echo hi', optionsOf());
  child.stdout.send(Buffer.from('out'));
  child.stderr.send(Buffer.from('err'));
  child.emit('close', 0, null);
  const result = await pending;
  assert.deepEqual(result, {
    stdout: Buffer.from('out'),
    stderr: Buffer.from('err'),
    exitCode: 0,
    signal: null,
    timedOut: false,
    overflowed: false,
    aborted: false,
  });
  assert.equal(killTree.mock.calls.length, 0);
});

test('spawn 参数：cwd/env/pipe/verbatim/detached 按平台装配', async () => {
  const child = nextChild();
  const runner = new ShellProcessRunner(vi.fn());
  const pending = runner.run('echo hi', optionsOf({ cwd: 'C:\\work' }));
  const call = core.spawn.mock.calls[0] as unknown[];
  assert.equal(typeof call[0], 'string');
  assert.equal(Array.isArray(call[1]), true);
  const spawnOptions = call[2] as {
    readonly cwd?: string;
    readonly env?: unknown;
    readonly windowsHide?: boolean;
    readonly stdio?: readonly string[];
    readonly windowsVerbatimArguments?: boolean;
    readonly detached?: boolean;
  };
  assert.equal(spawnOptions.cwd, 'C:\\work');
  assert.deepEqual(spawnOptions.env, { PATH: process.env['PATH'] ?? '' });
  assert.deepEqual(spawnOptions.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(spawnOptions.windowsHide, true);
  assert.equal(spawnOptions.windowsVerbatimArguments, process.platform === 'win32');
  assert.equal(spawnOptions.detached, process.platform !== 'win32');
  child.emit('close', 0, null);
  await pending;
});

test('字符串 chunk 也会被 Buffer 化（stdout 解码前的原始字节）', async () => {
  const child = nextChild();
  const runner = new ShellProcessRunner(vi.fn());
  const pending = runner.run('echo hi', optionsOf());
  child.stdout.send('文本');
  child.emit('close', 0, null);
  const result = await pending;
  assert.deepEqual(result.stdout, Buffer.from('文本'));
});

test('超时：树杀 + close 回传真实信号 + timedOut', async () => {
  vi.useFakeTimers();
  const child = nextChild();
  const killTree = vi.fn();
  const runner = new ShellProcessRunner(killTree);
  const pending = runner.run('sleep 1', optionsOf({ timeoutMs: 250 }));
  await vi.advanceTimersByTimeAsync(249);
  assert.equal(killTree.mock.calls.length, 0);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(killTree.mock.calls.length, 1);
  assert.equal(killTree.mock.calls[0]?.[0], child);
  child.emit('close', null, 'SIGTERM');
  const result = await pending;
  assert.deepEqual(result, {
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    exitCode: null,
    signal: 'SIGTERM',
    timedOut: true,
    overflowed: false,
    aborted: false,
  });
  assert.equal(vi.getTimerCount(), 0);
});

test('树杀成功但 close 永不到来 ⇒ 3s 宽限期以 SIGKILL 强制收尾', async () => {
  vi.useFakeTimers();
  nextChild();
  const runner = new ShellProcessRunner(vi.fn());
  const pending = runner.run('hang', optionsOf({ timeoutMs: 100 }));
  await vi.advanceTimersByTimeAsync(100);
  await vi.advanceTimersByTimeAsync(2_999);
  let settled = false;
  void pending.then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  await vi.advanceTimersByTimeAsync(1);
  const result = await pending;
  assert.equal(result.exitCode, null);
  assert.equal(result.signal, 'SIGKILL');
  assert.equal(result.timedOut, true);
});

test('输出超限：只树杀一次，后续数据丢弃，close 后 overflowed 且超限路不保留缓冲', async () => {
  const child = nextChild();
  const killTree = vi.fn();
  const runner = new ShellProcessRunner(killTree);
  const pending = runner.run('flood', optionsOf({ maxBufferBytes: 4 }));
  child.stdout.send(Buffer.from('12345'));
  assert.equal(killTree.mock.calls.length, 1);
  child.stdout.send(Buffer.from('67890'));
  child.stderr.send(Buffer.from('error-too-long'));
  assert.equal(killTree.mock.calls.length, 1, '超限后不得重复树杀');
  child.emit('close', 0, null);
  const result = await pending;
  assert.equal(result.overflowed, true);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr.length, 0);
});

test('abort（运行中）：立即树杀并置 aborted；close 回传信号', async () => {
  const child = nextChild();
  const killTree = vi.fn();
  const controller = new AbortController();
  const runner = new ShellProcessRunner(killTree);
  const pending = runner.run('long', optionsOf({ signal: controller.signal }));
  controller.abort();
  assert.equal(killTree.mock.calls.length, 1);
  child.emit('close', null, 'SIGTERM');
  const result = await pending;
  assert.equal(result.aborted, true);
  assert.equal(result.timedOut, false);
  assert.equal(result.signal, 'SIGTERM');
});

test('abort（启动前已取消）：仍 spawn 但立刻树杀，避免白留一棵树', async () => {
  const child = nextChild();
  const killTree = vi.fn();
  const controller = new AbortController();
  controller.abort();
  const runner = new ShellProcessRunner(killTree);
  const pending = runner.run('x', optionsOf({ signal: controller.signal }));
  assert.equal(killTree.mock.calls.length, 1);
  child.emit('close', 1, null);
  const result = await pending;
  assert.equal(result.aborted, true);
  assert.equal(result.exitCode, 1);
});

test('子进程 error 事件 ⇒ reject；已收尾后的 error / close 被忽略', async () => {
  const child = nextChild();
  const runner = new ShellProcessRunner(vi.fn());
  const pending = runner.run('x', optionsOf());
  child.emit('error', new Error('spawn failed'));
  await assert.rejects(pending, /spawn failed/);

  const late = nextChild();
  const second = runner.run('x', optionsOf());
  late.emit('close', 0, null);
  const result = await second;
  late.emit('error', new Error('late'));
  late.emit('close', 9, null);
  assert.equal(result.exitCode, 0);
});

test('spawn 同步抛错（Error / 非 Error）⇒ reject 归一为 Error', async () => {
  core.spawn.mockImplementationOnce(() => {
    throw new Error('ENOENT');
  });
  const runner = new ShellProcessRunner(vi.fn());
  await assert.rejects(runner.run('x', optionsOf()), /ENOENT/);

  core.spawn.mockImplementationOnce(() => {
    throw 'string failure';
  });
  await assert.rejects(runner.run('x', optionsOf()), /string failure/);
});

test('PTY 形态：Windows 原生不可用 ⇒ 同步抛错被转成 reject（fail-closed）', async () => {
  const runner = new ShellProcessRunner(vi.fn());
  if (process.platform === 'win32') {
    await assert.rejects(runner.run('vim', optionsOf({ pty: true })), /PTY（tty）在当前平台不可用/);
    assert.equal(core.spawn.mock.calls.length, 0);
    return;
  }
  const child = nextChild();
  const pending = runner.run('vim', optionsOf({ pty: true }));
  assert.equal((core.spawn.mock.calls[0] as unknown[])[0], 'script');
  child.emit('close', 0, null);
  await pending;
});

test('输出流为 null ⇒ 跳过收集（不抛错）', async () => {
  const child = new FakeChild();
  (child as unknown as { stdout: null }).stdout = null;
  (child as unknown as { stderr: null }).stderr = null;
  core.spawn.mockReturnValueOnce(child);
  const runner = new ShellProcessRunner(vi.fn());
  const pending = runner.run('x', optionsOf());
  child.emit('close', 0, null);
  const result = await pending;
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr.length, 0);
});

test('isDllInitFailure：只有「退出码命中 + 两路全空 + 未超时/取消/截断」才算', () => {
  const base: ShellRunOutcome = {
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    exitCode: 3221225794,
    signal: null,
    timedOut: false,
    overflowed: false,
    aborted: false,
  };
  assert.equal(ShellProcessRunner.isDllInitFailure(base), true);
  assert.equal(ShellProcessRunner.isDllInitFailure({ ...base, exitCode: -1073741502 }), true);
  assert.equal(ShellProcessRunner.isDllInitFailure({ ...base, exitCode: 1 }), false);
  assert.equal(ShellProcessRunner.isDllInitFailure({ ...base, exitCode: null }), false);
  assert.equal(ShellProcessRunner.isDllInitFailure({ ...base, stdout: Buffer.from('x') }), false);
  assert.equal(ShellProcessRunner.isDllInitFailure({ ...base, stderr: Buffer.from('x') }), false);
  assert.equal(ShellProcessRunner.isDllInitFailure({ ...base, timedOut: true }), false);
  assert.equal(ShellProcessRunner.isDllInitFailure({ ...base, aborted: true }), false);
  assert.equal(ShellProcessRunner.isDllInitFailure({ ...base, overflowed: true }), false);
  assert.equal(new ShellProcessRunner().needsConsoleInheritance(), false);
});
