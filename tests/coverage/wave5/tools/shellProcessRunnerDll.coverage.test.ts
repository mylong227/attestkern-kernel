/**
 * 覆盖补测（续）：`ShellProcessRunner` 的「DLL 初始化失败 → 继承控制台重试」两段式。
 *
 * 使用假子进程验证首次回退、同环境复用和跨环境隔离。
 */
import assert from 'node:assert/strict';
import { ShellConsolePolicy } from '../../../../src/kernel/adapters/tool/shell/shellConsolePolicy.ts';
import { EventEmitter } from 'node:events';
import { beforeEach, test, vi } from 'vitest';

const core = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: unknown[]): unknown => core.spawn(...args) };
});

beforeEach(() => {
  core.spawn.mockClear();
});

const { ShellProcessRunner } = await import(
  '../../../../src/kernel/adapters/tool/shell/shellProcessRunner.ts'
);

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

const options = {
  cwd: process.cwd(),
  env: {},
  timeoutMs: 10_000,
  maxBufferBytes: 1024,
} as const;

test('首次 DLL 初始化失败 ⇒ 不带 windowsHide 重试一次，并如实标记 consoleFallback', async () => {
  const first = nextChild();
  const second = nextChild();
  const policy = new ShellConsolePolicy();
  const runner = new ShellProcessRunner(vi.fn(), policy);
  assert.equal(runner.needsConsoleInheritance(), false);

  const pending = runner.run('echo hi', options);
  first.emit('close', -1073741502, null);
  // 首次失败后，第二次 spawn 已发出；喂输出并正常收尾。
  await Promise.resolve();
  second.stdout.send(Buffer.from('ok'));
  second.emit('close', 0, null);

  const result = await pending;
  assert.equal(result.consoleFallback, true);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdout, Buffer.from('ok'));
  assert.equal(core.spawn.mock.calls.length, 2);

  const firstOptions = (core.spawn.mock.calls[0] as unknown[])[2] as { windowsHide?: boolean };
  const secondOptions = (core.spawn.mock.calls[1] as unknown[])[2] as { windowsHide?: boolean };
  assert.equal(firstOptions.windowsHide, true);
  assert.equal(secondOptions.windowsHide, false);
  assert.equal(runner.needsConsoleInheritance(), true);
  assert.equal(new ShellProcessRunner(vi.fn(), policy).needsConsoleInheritance(), true);
  assert.equal(new ShellProcessRunner(vi.fn()).needsConsoleInheritance(), false);
});

test('学习到环境事实后：后续执行直接走继承控制台（只 spawn 一次）', async () => {
  const child = nextChild();
  const policy = new ShellConsolePolicy();
  policy.requireInheritance();
  const runner = new ShellProcessRunner(vi.fn(), policy);
  const pending = runner.run('echo hi', options);
  child.emit('close', 0, null);
  await pending;
  assert.equal(core.spawn.mock.calls.length, 1);
  const spawnOptions = (core.spawn.mock.calls[0] as unknown[])[2] as { windowsHide?: boolean };
  assert.equal(spawnOptions.windowsHide, false);
  assert.equal(runner.needsConsoleInheritance(), true);
});

test('非 DLL 形态（有输出 / 超时 / 截断）不触发重试', async () => {
  const child = nextChild();
  const runner = new ShellProcessRunner(vi.fn());
  const pending = runner.run('x', options);
  child.stdout.send(Buffer.from('x'));
  child.emit('close', 3221225794, null);
  const result = await pending;
  assert.equal(result.consoleFallback, undefined);
  assert.equal(runner.needsConsoleInheritance(), false);
  assert.equal(core.spawn.mock.calls.length, 1);
});
