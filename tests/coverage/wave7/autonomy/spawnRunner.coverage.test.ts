/**
 * wave7 补测 · 媒体子进程执行器的缺省启动实现与强杀兜底。
 *
 * 本文件把 `node:child_process.spawn` 换成假子进程（PassThrough + EventEmitter）：
 * **不启动任何真实媒体进程**。覆盖：缺省 `spawnRealChild`（默认参数）、
 * SIGTERM → SIGKILL 兜底（kill 抛错也要结算）、取消路径同构、重复结算守卫、stdout 切片。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, test, vi } from 'vitest';

interface FakeChild {
  readonly stdout: PassThrough;
  readonly stderr: PassThrough;
  readonly on: (event: string, listener: (...args: unknown[]) => void) => void;
  readonly kill: (signal?: string) => void;
  readonly kills: string[];
}

const childState = vi.hoisted(() => ({
  current: undefined as FakeChild | undefined,
}));

vi.mock('node:child_process', () => ({
  spawn: (): FakeChild => {
    if (childState.current === undefined) throw new Error('未设置假子进程');
    return childState.current;
  },
}));

import { SpawnMediaProcessRunner } from '../../../../src/kernel/adapters/media/spawnMediaProcessRunner.ts';

/** 造假子进程；`failOnKill` 决定 SIGKILL 时是否抛错。 */
const fakeChildOf = (failOnKill: boolean): FakeChild => {
  const emitter = new EventEmitter();
  const kills: string[] = [];
  const child: FakeChild = {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    on: (event, listener) => {
      emitter.on(event, listener);
    },
    kill: (signal) => {
      kills.push(signal ?? 'SIGTERM');
      if (signal === 'SIGKILL' && failOnKill) throw new Error('进程已退出');
    },
    kills,
  };
  (child as unknown as { emitter: EventEmitter }).emitter = emitter;
  return child;
};

const emitOf = (child: FakeChild, event: string, ...args: unknown[]): void => {
  (child as unknown as { emitter: EventEmitter }).emitter.emit(event, ...args);
};

afterEach(() => {
  childState.current = undefined;
  vi.useRealTimers();
});

test('SpawnMediaProcessRunner：缺省 spawn 实现 + 超时后 SIGKILL 抛错仍强制结算，重复结算被守卫', async () => {
  vi.useFakeTimers();
  const child = fakeChildOf(true);
  childState.current = child;
  const runner = new SpawnMediaProcessRunner();
  const pending = runner.run({ command: 'ffmpeg', args: ['-v'], timeoutMs: 5, maxOutputBytes: 10 });
  await vi.advanceTimersByTimeAsync(5);
  await vi.advanceTimersByTimeAsync(3_000);
  const outcome = await pending;
  assert.equal(outcome.timedOut, true);
  assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL']);
  emitOf(child, 'close', 0);
  emitOf(child, 'error', new Error('晚到错误'));
  assert.equal(outcome.exitCode, null, '已结算后的事件不得改写结果');
});

test('SpawnMediaProcessRunner：取消路径同样 SIGKILL 兜底（kill 抛错无害），输出按上限切片', async () => {
  vi.useFakeTimers();
  const child = fakeChildOf(true);
  childState.current = child;
  const controller = new AbortController();
  const runner = new SpawnMediaProcessRunner();
  const pending = runner.run({
    command: 'ffmpeg',
    args: [],
    timeoutMs: 60_000,
    maxOutputBytes: 3,
    signal: controller.signal,
  });
  child.stdout.write(Buffer.from('ab'));
  child.stdout.write(Buffer.from('cdef'));
  controller.abort();
  await vi.advanceTimersByTimeAsync(3_000);
  const outcome = await pending;
  assert.equal(outcome.aborted, true);
  assert.equal(outcome.stdout.toString(), 'abc');
  assert.equal(outcome.truncated, true);
  assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL']);
});
