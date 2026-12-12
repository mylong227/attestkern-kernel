/**
 * `FileLock` 陈旧锁接管的竞态判据（2026-12-12 CR5）。
 *
 * 判定「陈旧」与 `rename` 接管之间，别的进程可能已经接管并建好新锁；后到者若不复核
 * 「挪走的确实是刚才判定陈旧的那把锁」，就会把别人的**活锁**挪走并自建锁 ⇒ 双持锁。
 * 该竞态无法用真实 fs 稳定复现，故只 mock `node:fs.renameSync`：在接管窗口内把
 * 锁目录换成另一把活锁，其余 fs 调用走真实实现。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ swapLockOnRename: false }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const renameSync = ((...args: Parameters<typeof actual.renameSync>): ReturnType<typeof actual.renameSync> => {
    const [from, to] = args;
    if (state.swapLockOnRename && String(from).endsWith('.lock')) {
      state.swapLockOnRename = false;
      // 模拟「另一个进程在我们判定陈旧之后接管并建好活锁」：先删旧目录，再落活锁。
      actual.rmSync(String(from), { recursive: true, force: true });
      actual.mkdirSync(String(from));
      actual.writeFileSync(
        join(String(from), 'owner.json'),
        `${JSON.stringify({ token: 99, pid: process.pid + 1, host: 'other-host', at: Date.now() })}\n`,
        'utf8',
      );
    }
    return actual.renameSync(from, to);
  }) as typeof actual.renameSync;
  return { ...actual, renameSync };
});

import { FileLock } from '../../src/kernel/util/concurrency/fileLock.ts';

const roots: string[] = [];

const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-filelock-race-'));
  roots.push(root);
  return root;
};

const writeOwner = (lockDir: string, owner: Record<string, unknown>): void => {
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'owner.json'), `${JSON.stringify(owner)}\n`, 'utf8');
};

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CR5：接管窗口内锁已被别人换成活锁 ⇒ 放回并拒绝（不得双持锁）', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lockDir = `${target}.lock`;
  // 死者锁：token=5、刷新时刻远超租约 ⇒ isExpiredOf 为真。
  writeOwner(lockDir, { token: 5, pid: process.pid, host: 'self', at: Date.now() - 60_000 });
  state.swapLockOnRename = true;
  try {
    const lock = new FileLock(target, { leaseMs: 30, waitMs: 1 });
    assert.equal(lock.tryAcquire(), false, '别人的活锁不得被吞掉');
    assert.equal(lock.holder()?.token, 99, '放回后磁盘上的持有者仍是别人那把活锁');
  } finally {
    state.swapLockOnRename = false;
  }
  const restored = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8')) as {
    readonly token?: number;
    readonly at?: number;
  };
  assert.equal(restored.token, 99, '别人的活锁必须放回原位');
  rmSync(root, { recursive: true, force: true });
});

test('CR5：普通陈旧锁接管仍成功，token 单调抬升', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lockDir = `${target}.lock`;
  writeOwner(lockDir, { token: 7, pid: process.pid, host: 'self', at: Date.now() - 60_000 });
  const lock = new FileLock(target, { leaseMs: 30, waitMs: 1 });
  assert.equal(lock.tryAcquire(), true);
  assert.equal(lock.holder()?.token, 8);
  lock.release();
  assert.equal(lock.holder(), undefined);
  rmSync(root, { recursive: true, force: true });
});
