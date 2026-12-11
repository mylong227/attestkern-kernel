/**
 * wave5 sweep：并发原语——原子写入器（唯一临时名 / 重试 / 权限与耐久性）与
 * 会话公平调度器（SFQ 标签 / 队列上限 / 取消 / 共享实例淘汰）。
 *
 * 全部临时目录 + 内存任务；不触网、不起子进程。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AtomicFileWriter } from '../../../../src/kernel/util/concurrency/atomicFileWriter.ts';
import { FairSessionScheduler } from '../../../../src/kernel/util/concurrency/fairSessionScheduler.ts';
import { LockError } from '../../../../src/kernel/util/concurrency/lockError.ts';

/** 临时目录夹具（前缀 `attestkern-cov-t-`）。 */
class TempDir {
  public readonly path: string;

  private constructor(path: string) {
    this.path = path;
  }

  public static create(): TempDir {
    return new TempDir(mkdtempSync(join(tmpdir(), 'attestkern-cov-t-')));
  }

  public dispose(): void {
    rmSync(this.path, { recursive: true, force: true });
  }
}

const codeError = (code: string): NodeJS.ErrnoException => {
  const error = new Error(code) as NodeJS.ErrnoException;
  error.code = code;
  return error;
};

const withPlatform = async <T>(platform: string, action: () => Promise<T> | T): Promise<T> => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    return await action();
  } finally {
    if (descriptor !== undefined) Object.defineProperty(process, 'platform', descriptor);
  }
};

test('atomicWriter：文本 / 字节 / 同步写入往返，自动建父目录', async () => {
  const temp = TempDir.create();
  try {
    const target = join(temp.path, 'a', 'b', 'file.txt');
    await AtomicFileWriter.write(target, 'hello');
    assert.equal(readFileSync(target, 'utf8'), 'hello');
    await AtomicFileWriter.write(target, 'world', { mode: 0o600 });
    assert.equal(readFileSync(target, 'utf8'), 'world');

    const bytes = join(temp.path, 'bytes.bin');
    await AtomicFileWriter.writeBytes(bytes, new Uint8Array([1, 2, 3]));
    assert.deepEqual([...readFileSync(bytes)], [1, 2, 3]);

    const sync = join(temp.path, 'sync.txt');
    AtomicFileWriter.writeSync(sync, 'sync-content');
    assert.equal(readFileSync(sync, 'utf8'), 'sync-content');
    AtomicFileWriter.writeSync(sync, 'sync-2', { preserveMode: false });
    assert.equal(readFileSync(sync, 'utf8'), 'sync-2');
  } finally {
    temp.dispose();
  }
});

test('atomicWriter：durable 与 POSIX 权限分支（平台桩，不依赖宿主）', async () => {
  const temp = TempDir.create();
  try {
    await withPlatform('linux', async () => {
      const target = join(temp.path, 'posix.txt');
      await AtomicFileWriter.write(target, 'durable', { durable: true, mode: 0o640 });
      assert.equal(readFileSync(target, 'utf8'), 'durable');

      AtomicFileWriter.writeSync(target, 'durable-sync', { durable: true, preserveMode: true });
      assert.equal(readFileSync(target, 'utf8'), 'durable-sync');

      mkdirSync(join(temp.path, 'as-dir'));
      await AtomicFileWriter.write(join(temp.path, 'as-dir'), 'x').catch(() => undefined);
    });
  } finally {
    temp.dispose();
  }
});

test('atomicWriter：可重试错误退避后成功；不可重试立即上抛', async () => {
  const temp = TempDir.create();
  try {
    const target = join(temp.path, 'retry.txt');
    const seen: number[] = [];
    await AtomicFileWriter.write(target, 'retried', {
      beforeRenameAttempt: (attempt) => {
        seen.push(attempt);
        if (attempt === 0) throw codeError('EPERM');
      },
    });
    assert.deepEqual(seen, [0, 1]);
    assert.equal(readFileSync(target, 'utf8'), 'retried');

    const blocked = join(temp.path, 'blocked.txt');
    await assert.rejects(
      () =>
        AtomicFileWriter.write(blocked, 'x', {
          beforeRenameAttempt: () => {
            throw codeError('ENOENT');
          },
        }),
      /ENOENT/u,
    );
    assert.equal(existsSync(blocked), false);
  } finally {
    temp.dispose();
  }
});

test('atomicWriter：同步重试一次后成功；重试耗尽抛 AttestError', async () => {
  const temp = TempDir.create();
  try {
    const target = join(temp.path, 'sync-retry.txt');
    let attempts = 0;
    AtomicFileWriter.writeSync(target, 'ok', {
      beforeRenameAttempt: () => {
        attempts += 1;
        if (attempts === 1) throw codeError('EBUSY');
      },
    });
    assert.equal(attempts, 2);
    assert.equal(readFileSync(target, 'utf8'), 'ok');

    const exhausted = join(temp.path, 'exhausted.txt');
    await assert.rejects(
      AtomicFileWriter.write(exhausted, 'x', {
        beforeRenameAttempt: () => {
          throw codeError('EACCES');
        },
      }),
      /原子替换失败/u,
    );
    assert.equal(existsSync(exhausted), false);
  } finally {
    temp.dispose();
  }
});

test('atomicWriter：remove 幂等（不存在不抛）', async () => {
  const temp = TempDir.create();
  try {
    const target = join(temp.path, 'gone.txt');
    writeFileSync(target, 'x', 'utf8');
    await AtomicFileWriter.remove(target);
    assert.equal(existsSync(target), false);
    await AtomicFileWriter.remove(target);
  } finally {
    temp.dispose();
  }
});

test('fairScheduler：非法并发上限构造即抛', () => {
  for (const limit of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => new FairSessionScheduler({ limit }), RangeError);
  }
});

test('fairScheduler：并发上限 + 队列统计 + 非 Error 拒绝归一', async () => {
  const scheduler = new FairSessionScheduler({
    limit: 1,
    maxQueuePerSession: 1,
    maxQueueTotal: 2,
  });
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = scheduler.run('s1', async () => {
    await gate;
    return 1;
  });
  const second = scheduler.run('s1', async () => 2);
  await assert.rejects(() => scheduler.run('s1', async () => 3), (error: unknown) => {
    assert.ok(error instanceof LockError);
    assert.equal(error.code, 'queue-full');
    return true;
  });
  release?.();
  assert.equal(await first, 1);
  assert.equal(await second, 2);
  const stats = scheduler.stats();
  assert.equal(stats.limit, 1);
  assert.ok(stats.dispatched >= 1);
  await assert.rejects(
    () =>
      scheduler.run('s2', async () => {
        throw 'plain-string';
      }),
    /plain-string/u,
  );
});

test('fairScheduler：全局队列上限 / 取消 / 超时 / 权重归一', async () => {
  const scheduler = new FairSessionScheduler({
    limit: 1,
    maxQueuePerSession: 2,
    maxQueueTotal: 2,
    weightOf: (id) => (id === 'heavy' ? 100 : Number.NaN),
  });
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = scheduler.run('a', async () => {
    await gate;
    return 1;
  });
  const queued = scheduler.run('heavy', async () => 2);
  const queued2 = scheduler.run('b', async () => 3);
  await assert.rejects(
    () => scheduler.run('c', async () => 4),
    (error: unknown) => error instanceof LockError && error.code === 'queue-full',
  );
  release?.();
  assert.equal(await running, 1);
  assert.equal(await queued, 2);
  assert.equal(await queued2, 3);

  const preAborted = new FairSessionScheduler({ limit: 1, maxQueuePerSession: 2, maxQueueTotal: 4 });
  const preHold = preAborted.run('p0', async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return 'p0';
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => preAborted.run('c', async () => 4, { signal: controller.signal }),
    (error: unknown) => error instanceof LockError && error.code === 'aborted',
  );
  assert.equal(await preHold, 'p0');

  const timeoutScheduler = new FairSessionScheduler({ limit: 1, maxQueuePerSession: 2 });
  const blocker = timeoutScheduler.run('x', async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    return 'slow';
  });
  const timedOut = timeoutScheduler.run('y', async () => 'never', { timeoutMs: 5 });
  await assert.rejects(timedOut, (error: unknown) => error instanceof LockError && error.code === 'timeout');
  assert.equal(await blocker, 'slow');

  const abortScheduler = new FairSessionScheduler({ limit: 1, maxQueuePerSession: 2 });
  const hold = abortScheduler.run('p', async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    return 'hold';
  });
  const controller2 = new AbortController();
  const aborted = abortScheduler.run('q', async () => 'never', { signal: controller2.signal });
  controller2.abort();
  await assert.rejects(aborted, (error: unknown) => error instanceof LockError && error.code === 'aborted');
  assert.equal(await hold, 'hold');
});

test('fairScheduler：共享实例复用 / 淘汰空闲 / forgetShared', () => {
  FairSessionScheduler.forgetShared();
  try {
    const first = FairSessionScheduler.shared('k1', { limit: 2 });
    assert.equal(FairSessionScheduler.shared('k1', { limit: 9 }), first);
    FairSessionScheduler.forgetShared('k1');
    assert.notEqual(FairSessionScheduler.shared('k1', { limit: 2 }), first);

    for (let i = 0; i < FairSessionScheduler.MAX_SHARED_SCHEDULERS; i += 1) {
      FairSessionScheduler.shared(`idle-${String(i)}`, { limit: 1 });
    }
    const created = FairSessionScheduler.shared('overflow', { limit: 1 });
    assert.equal(created.stats().limit, 1);

    for (let i = 0; i < FairSessionScheduler.MAX_SHARED_SCHEDULERS; i += 1) {
      FairSessionScheduler.shared(`active-${String(i)}`, { limit: 1, maxQueuePerSession: 2 });
    }
    const active = FairSessionScheduler.shared('still', { limit: 3 });
    assert.equal(active.stats().limit, 3);
  } finally {
    FairSessionScheduler.forgetShared();
  }
});
