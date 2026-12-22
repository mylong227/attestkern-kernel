/**
 * 覆盖补测：`adapters/tool/fs/workspaceFileCoordinator.ts`（工作区文件访问协调器）。
 *
 * 真实临时目录 + 真锁（不 mock fs）；只把 `AsyncFileLock` 当作「另一个进程」占锁。
 * 覆盖读单飞/限长读/取消、写租约（读/写/备份/删）、批量写、代次推进、缓存淘汰、
 * 跨进程 busy/aborted、锁目录创建失败与错误码。
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { WorkspaceFileCoordinator } from '../../../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { WorkspaceFilePath } from '../../../../src/kernel/adapters/tool/fs/workspaceFilePath.ts';
import { AsyncFileLock } from '../../../../src/kernel/util/concurrency/asyncFileLock.ts';
import { LockError } from '../../../../src/kernel/util/concurrency/lockError.ts';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-q-coord-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const until = async (condition: () => boolean, timeoutMs = 2_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('等待条件超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const deferred = (): { readonly promise: Promise<void>; readonly resolve: () => void } => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
};

const lockTargetOf = (root: string, file: string): string =>
  join(root, '.attestkern', 'locks', WorkspaceFilePath.hashOf(WorkspaceFilePath.keyOf(file)));

test('of：同根同实例；forget(root) 只删一个；forget() 清空', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const first = pool.of(root);
  const second = pool.of(root);
  assert.equal(first, second);
  assert.equal(pool.cachedRootCount(), 1);

  const other = await tempRoot();
  pool.of(other);
  assert.equal(pool.cachedRootCount(), 2);

  pool.forget(root);
  assert.equal(pool.cachedRootCount(), 1);
  pool.forget();
  assert.equal(pool.cachedRootCount(), 0);
});

test('缓存上限 32：超限淘汰最旧空闲实例，计数不增长', () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const base = join(tmpdir(), 'attestkern-cov-q-cache', String(Date.now()));
  const keys = Array.from({ length: 32 }, (_, index) => join(base, `r${String(index)}`));
  for (const key of keys) pool.of(key);
  assert.equal(pool.cachedRootCount(), WorkspaceFileCoordinator.MAX_CACHED_ROOTS);

  const extra = join(base, 'r-extra');
  pool.of(extra);
  assert.equal(pool.cachedRootCount(), 32);
  // 最旧（keys[0]）被淘汰：再取它是新实例。
  assert.notEqual(pool.of(keys[0] ?? ''), pool.of(extra));
});

test('缓存淘汰跳过活跃实例：持有读锁的协调器永不被替换（避免双账本）', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const active = pool.of(root);
  const gate = deferred();
  let entered = false;
  const holding = active.withRead('a.txt', async () => {
    entered = true;
    await gate.promise;
    return 'x';
  });
  await until(() => entered);
  pool.forget(root);
  assert.equal(pool.of(root), active);

  const base = join(tmpdir(), 'attestkern-cov-q-cache-active', String(Date.now()));
  for (let index = 0; index < 40; index += 1) {
    pool.of(join(base, `r${String(index)}`));
    assert.equal(pool.of(root), active, '活跃实例必须仍命中缓存');
  }
  gate.resolve();
  assert.equal(await holding, 'x');
});

test('readText：默认/限长读；同一 (路径, 上限) 的并发读单飞共享一次 IO', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const file = join(root, 'a.txt');
  await writeFile(file, 'hello', 'utf8');
  const coordinator = pool.of(root);
  assert.equal(await coordinator.readText(file), 'hello');
  assert.equal(await coordinator.readText(file, 5), 'hello');

  const first = coordinator.readText(file);
  const second = coordinator.readText(file);
  assert.equal(coordinator.stats().inflightReads, 1);
  assert.deepEqual(await Promise.all([first, second]), ['hello', 'hello']);
  assert.equal(coordinator.stats().inflightReads, 0, '完成后必须清空在飞表');

  // 不同上限使用不同单飞键（不会互相连坐）。
  await assert.rejects(coordinator.readText(file, 4), /文件过大/);
  assert.equal(await coordinator.readText(file, 5), 'hello');
});

test('readText：stat 预判超限 ⇒ 明确「文件过大」且给出相对路径与字节数', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const file = join(root, 'big.txt');
  await writeFile(file, 'x'.repeat(10), 'utf8');
  const coordinator = pool.of(root);
  await assert.rejects(
    coordinator.readText(file, 5),
    (error: unknown) =>
      error instanceof LockError &&
      error.code === 'unavailable' &&
      /文件过大/.test(error.message) &&
      /big\.txt/.test(error.message) &&
      /10 字节/.test(error.message) &&
      /5 字节/.test(error.message),
  );
});

test('readText：已取消的信号在开始前直接拒绝；等待中取消拒绝「等待读取时被取消」', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const file = join(root, 'a.txt');
  await writeFile(file, 'text', 'utf8');
  const coordinator = pool.of(root);

  await assert.rejects(
    coordinator.readText(file, 1024, AbortSignal.abort()),
    (error: unknown) => error instanceof LockError && error.code === 'aborted' && /开始前已被取消/.test(error.message),
  );

  const controller = new AbortController();
  const pending = coordinator.readText(file, undefined, controller.signal);
  controller.abort();
  await assert.rejects(
    pending,
    (error: unknown) => error instanceof LockError && error.code === 'aborted' && /等待读取时被取消/.test(error.message),
  );
});

test('withRead：租约读文本（含 maxBytes），任务结束释放读锁', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const file = join(root, 'a.txt');
  await writeFile(file, 'lease-text', 'utf8');
  const coordinator = pool.of(root);
  const text = await coordinator.withRead(file, async (lease) => {
    assert.equal(lease.absolutePath, file);
    return lease.readText(10);
  });
  assert.equal(text, 'lease-text');
  assert.equal(coordinator.stats().locks.readers, 0);
});

test('withWrite：租约读/写/备份/删除/guard；写入计数与代次推进', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const file = join(root, 'a.txt');
  const coordinator = pool.of(root);
  const baseline = coordinator.generation;

  const readBack = await coordinator.withWrite(file, async (lease) => {
    assert.equal(await lease.read(), undefined, '文件不存在时读回 undefined');
    lease.guard();
    await lease.write('v1');
    await lease.write('v2');
    await lease.backup();
    return lease.read();
  });
  assert.equal(readBack, 'v2');
  assert.equal(await readFile(file, 'utf8'), 'v2');
  assert.equal(await readFile(`${file}.bak`, 'utf8'), 'v2');
  assert.equal(coordinator.generation, baseline + 1);
  assert.equal(coordinator.stats().writes, 1);

  await coordinator.withWrite(file, (lease) => lease.remove());
  assert.equal(existsSync(file), false);
  assert.equal(coordinator.generation, baseline + 2);
});

test('withWrite：任务抛错不推进代次，但释放锁且失败写计入次数', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const file = join(root, 'a.txt');
  const coordinator = pool.of(root);
  const baseline = coordinator.generation;
  await assert.rejects(
    coordinator.withWrite(file, async (lease) => {
      await lease.write('partial');
      throw new Error('业务失败');
    }),
    /业务失败/,
  );
  assert.equal(coordinator.generation, baseline, '失败写不改变工作区事实');
  assert.equal(coordinator.stats().writes, 1);
  // 锁已释放：同一路径可再次成功写入。
  await coordinator.withWrite(file, (lease) => lease.write('after'));
  assert.equal(await readFile(file, 'utf8'), 'after');
});

test('withWrite 等进程内写锁超过 5ms ⇒ waits 计数 +1', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const file = join(root, 'a.txt');
  const coordinator = pool.of(root);
  let started = false;
  const holder = coordinator.withWrite(file, async (lease) => {
    started = true;
    await new Promise((resolve) => setTimeout(resolve, 250));
    await lease.write('A');
  });
  await until(() => started);
  const waiter = coordinator.withWrite(file, (lease) => lease.write('B'));
  await Promise.all([holder, waiter]);
  assert.equal(coordinator.stats().waits >= 1, true);
});

test('withWriteMany：按路径排序一次性持有，租约含全部目标并推进代次', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const first = join(root, 'a.txt');
  const second = join(root, 'b.txt');
  const coordinator = pool.of(root);
  const baseline = coordinator.generation;
  const seen: string[] = [];
  await coordinator.withWriteMany([first, second], async (leases) => {
    assert.equal(leases.size, 2);
    for (const [path, lease] of leases) {
      seen.push(path);
      await lease.write(`v:${path}`);
    }
  });
  assert.deepEqual(seen, [first, second]);
  assert.equal(await readFile(first, 'utf8'), `v:${first}`);
  assert.equal(await readFile(second, 'utf8'), `v:${second}`);
  assert.equal(coordinator.generation, baseline + 1);
  assert.equal(coordinator.stats().writes, 1);
});

test('withWriteMany：空路径列表 ⇒ 空租约仍安全执行并推进代次', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const coordinator = pool.of(root);
  const baseline = coordinator.generation;
  await coordinator.withWriteMany([], async (leases) => {
    assert.equal(leases.size, 0);
  });
  assert.equal(coordinator.generation, baseline + 1);
});

test('withWriteMany：已取消信号 ⇒ 不进入临界区（锁目录都不创建）', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const coordinator = pool.of(root);
  await assert.rejects(
    coordinator.withWriteMany([join(root, 'a.txt')], async () => undefined, {
      signal: AbortSignal.abort(),
    }),
    (error: unknown) => error instanceof LockError && error.code === 'aborted',
  );
  assert.equal(existsSync(join(root, '.attestkern')), false);
});

test('锁目录创建失败（.attestkern 是文件）⇒ LockError unavailable，可恢复重试', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  await writeFile(join(root, '.attestkern'), 'blocker', 'utf8');
  const coordinator = pool.of(root);
  await assert.rejects(
    coordinator.withWrite(join(root, 'a.txt'), async () => undefined),
    (error: unknown) => error instanceof LockError && error.code === 'unavailable' && /无法创建锁目录/.test(error.message),
  );
  assert.equal(coordinator.stats().locks.writers, 0, '失败后必须释放进程内写锁');
});

test('跨进程 busy：持有者信息可读 / 不可读两种文案', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const file = join(root, 'a.txt');
  await writeFile(file, 'before', 'utf8');
  const coordinator = pool.of(root, { processWaitMs: 0 });
  const target = lockTargetOf(root, file);
  await mkdir(join(root, '.attestkern', 'locks'), { recursive: true });

  // 锁目录存在但没有 owner.json：持有者不可读。
  await mkdir(`${target}.lock`);
  await assert.rejects(
    coordinator.withWrite(file, async () => undefined),
    (error: unknown) =>
      error instanceof LockError && error.code === 'busy' && /持有者信息不可读/.test(error.message),
  );
  await rm(`${target}.lock`, { recursive: true, force: true });

  // 真实占锁者：文案带 pid/host/token 与等待时长。
  const blocker = new AsyncFileLock(target, { waitMs: 100, leaseMs: 30_000, sliceMs: 3 });
  assert.equal(await blocker.acquire(), true);
  try {
    await assert.rejects(
      coordinator.withWrite(file, async () => undefined),
      (error: unknown) =>
        error instanceof LockError &&
        error.code === 'busy' &&
        /持有者 pid=/.test(error.message) &&
        /本次未写入/.test(error.message),
    );
  } finally {
    blocker.release();
  }
  assert.equal(await readFile(file, 'utf8'), 'before');
});

test('等跨进程锁期间被取消 ⇒ aborted（该停），不混成 busy（可重试）', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const file = join(root, 'a.txt');
  await writeFile(file, 'before', 'utf8');
  const coordinator = pool.of(root, { processWaitMs: 2_000 });
  const target = lockTargetOf(root, file);
  await mkdir(join(root, '.attestkern', 'locks'), { recursive: true });
  const blocker = new AsyncFileLock(target, { waitMs: 100, leaseMs: 30_000, sliceMs: 3 });
  assert.equal(await blocker.acquire(), true);
  try {
    const controller = new AbortController();
    let entered = false;
    const waiting = coordinator.withWrite(
      file,
      async () => {
        entered = true;
      },
      { signal: controller.signal },
    );
    await until(() => coordinator.stats().locks.writers === 1);
    controller.abort();
    await assert.rejects(
      waiting,
      (error: unknown) => error instanceof LockError && error.code === 'aborted' && /被取消/.test(error.message),
    );
    assert.equal(entered, false);
    assert.equal(coordinator.stats().locks.writers, 0);
  } finally {
    blocker.release();
  }
});

test('readText：文件不存在且带未取消信号 ⇒ 拒绝走 awaitAbortable 的失败回调', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = await tempRoot();
  const coordinator = pool.of(root);
  await assert.rejects(
    coordinator.readText(join(root, 'missing.txt'), 1024, new AbortController().signal),
    /ENOENT/,
  );
});

test('stats / codeOf：计数形状与错误码单点委托', () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const root = join(tmpdir(), 'attestkern-cov-q-stats', String(Date.now()));
  const coordinator = pool.of(root);
  assert.deepEqual(coordinator.stats(), {
    locks: { keys: 0, readers: 0, writers: 0, waiters: 0, peakReaders: 0, peakWriters: 0 },
    inflightReads: 0,
    writes: 0,
    waits: 0,
  });
  assert.equal(coordinator.generation, 0);
  assert.equal(WorkspaceFileCoordinator.codeOf(new LockError('busy', 'x')), 'busy');
  assert.equal(WorkspaceFileCoordinator.codeOf({ code: 'ENOENT' }), 'ENOENT');
  assert.equal(WorkspaceFileCoordinator.codeOf('plain'), undefined);
});
