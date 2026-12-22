/**
 * wave8 / core：`WorkspaceFileCoordinator` 的二次字节上限校验、批量获锁回滚与
 * 「全部活跃 ⇒ 不淘汰」保底。
 *
 * `node:fs/promises.stat` 用「指定路径返回伪造 size」的桩（只在本文件生效）来稳定复现
 * 「stat 之后文件已变大」的竞态分支，不依赖真实并发时序。
 * 临时目录前缀 `attestkern-cov-aa-`。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  fakeStatSize: undefined as number | undefined,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: async (path: string): Promise<import('node:fs').Stats> => {
      const real = await actual.stat(path);
      if (hooks.fakeStatSize !== undefined) {
        return Object.assign(Object.create(Object.getPrototypeOf(real)) as object, real, {
          size: hooks.fakeStatSize,
        }) as import('node:fs').Stats;
      }
      return real;
    },
  };
});

import { WorkspaceFileCoordinator } from '../../../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { LockError } from '../../../../src/kernel/util/concurrency/lockError.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-coord-'));
  hooks.fakeStatSize = undefined;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test('WorkspaceFileCoordinator：stat 通过但读入后超限 ⇒ 二次上限校验拒绝（竞态分支）', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const file = join(root, 'grow.txt');
  writeFileSync(file, 'x'.repeat(64), 'utf8');
  const coordinator = pool.of(root);
  hooks.fakeStatSize = 1;
  await assert.rejects(() => coordinator.readText(file, 8), (error: unknown) => {
    assert.ok(error instanceof LockError);
    assert.equal(error.code, 'unavailable');
    assert.match(error.message, /超过读取上限/u);
    return true;
  });
});

test('WorkspaceFileCoordinator：批量获锁中途超时 ⇒ 释放已获取的进程内写锁', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const first = join(root, 'a.txt');
  const second = join(root, 'b.txt');
  writeFileSync(first, 'a', 'utf8');
  writeFileSync(second, 'b', 'utf8');
  const coordinator = pool.of(root, { writeWaitMs: 5, processWaitMs: 200 });
  let releaseHolder: (() => void) | undefined;
  const held = new Promise<void>((resolveHeld) => {
    releaseHolder = resolveHeld;
  });
  const blocker = coordinator.withWrite(second, async () => held);
  await Promise.resolve();
  await assert.rejects(
    () =>
      coordinator.withWriteMany([first, second], async () => {
        throw new Error('不应执行到任务体');
      }),
    () => true,
  );
  releaseHolder?.();
  await blocker;
  // 第一条路径的锁已释放：再次批量写同一组路径不应挂死。
  const written: string[] = [];
  await coordinator.withWriteMany([first, second], async (leases) => {
    written.push(...leases.keys());
  });
  assert.equal(written.length, 2);
});

test('WorkspaceFileCoordinator：32 个全活跃协调器 ⇒ 不淘汰（宁可暂时超限也不造两个账本）', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const base = join(root, 'active');
  mkdirSync(base, { recursive: true });
  const pending: (() => void)[] = [];
  const coordinators = Array.from({ length: WorkspaceFileCoordinator.MAX_CACHED_ROOTS }, (_unused, index) => {
    const dir = join(base, String(index));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'f.txt');
    writeFileSync(file, 'x', 'utf8');
    return { dir, file, coordinator: pool.of(dir) };
  });
  const tasks = coordinators.map(({ file, coordinator }) =>
    coordinator.withRead(file, async () => new Promise<void>((releaseHeld) => {
      pending.push(releaseHeld);
    })),
  );
  await Promise.resolve();
  await Promise.resolve();
  const overflow = join(base, 'overflow');
  mkdirSync(overflow, { recursive: true });
  pool.of(overflow);
  assert.equal(pool.cachedRootCount(), WorkspaceFileCoordinator.MAX_CACHED_ROOTS + 1);
  for (const release of pending) release();
  await Promise.all(tasks);
});

test('WorkspaceFileCoordinator：写代次只在任务成功后推进', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const file = join(root, 'gen.txt');
  writeFileSync(file, 'g', 'utf8');
  const coordinator = pool.of(root);
  const before = coordinator.generation;
  await coordinator.withWrite(file, async () => undefined);
  assert.equal(coordinator.generation, before + 1);
  await assert.rejects(() =>
    coordinator.withWrite(file, async () => {
      throw new Error('失败写不改变工作区事实');
    }),
  );
  assert.equal(coordinator.generation, before + 1);
});

test('WorkspaceFileCoordinator：取消等待共享读不取消底层读（awaitAbortable 两分支）', async () => {
  const pool = WorkspaceFileCoordinator.createPool();
  const file = join(root, 'shared.txt');
  writeFileSync(file, 'shared', 'utf8');
  const coordinator = pool.of(root);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => coordinator.readText(file, 32, controller.signal), (error: unknown) => {
    assert.ok(error instanceof LockError);
    assert.equal(error.code, 'aborted');
    return true;
  });
  const ok = await coordinator.readText(file, 32, new AbortController().signal);
  assert.equal(ok, 'shared');
});
