/**
 * wave8 / core：`FileLock` 的接管 / 抢占 / 水位写失败等窄路径。
 *
 * `node:fs` 以「默认透传 + 指定调用抛错」的桩替换（只在本文件生效），
 * 不真实竞争进程、不 sleep 长窗口；临时目录前缀 `attestkern-cov-aa-`。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  renameThrows: false,
  mkdirThrowsOnSecond: false,
  statThrows: false,
  writeFileThrows: false,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  let mkdirCalls = 0;
  return {
    ...actual,
    renameSync: (from: string, to: string): void => {
      if (hooks.renameThrows) throw Object.assign(new Error('rename denied'), { code: 'EPERM' });
      actual.renameSync(from, to);
    },
    mkdirSync: (path: string, options?: { readonly recursive?: boolean }): string | undefined => {
      mkdirCalls += 1;
      if (hooks.mkdirThrowsOnSecond && mkdirCalls > 1) {
        throw Object.assign(new Error('mkdir denied'), { code: 'EEXIST' });
      }
      return actual.mkdirSync(path, options);
    },
    statSync: (path: string): import('node:fs').Stats => {
      if (hooks.statThrows) throw Object.assign(new Error('stat denied'), { code: 'EACCES' });
      return actual.statSync(path);
    },
    writeFileSync: (path: string, data: string): void => {
      if (hooks.writeFileThrows && String(path).endsWith('owner.json')) {
        throw Object.assign(new Error('write denied'), { code: 'EACCES' });
      }
      actual.writeFileSync(path, data);
    },
  };
});

import { FileLock } from '../../../../src/kernel/util/concurrency/fileLock.ts';
import { LockCompromisedError } from '../../../../src/kernel/util/concurrency/lockCompromisedError.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-lock-'));
  hooks.renameThrows = false;
  hooks.mkdirThrowsOnSecond = false;
  hooks.statThrows = false;
  hooks.writeFileThrows = false;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 让锁目录看起来已过期（没有 owner.json 时按目录 mtime 判）。 */
const ageLockDir = (lockDir: string): void => {
  // 直接回拨目录 mtime：不依赖真实等待，避免「新建目录 mtime 可能晚于 Date.now()」造成的边界抖动。
  const aged = new Date(Date.now() - 120_000);
  utimesSync(lockDir, aged, aged);
};

test('FileLock：未持有时 renew/assertHeld/release 的边界', () => {
  const lock = new FileLock(join(root, 'a.txt'));
  assert.equal(lock.renew(), false);
  assert.throws(() => lock.assertHeld(), LockCompromisedError);
  lock.release(); // 未持有：不得删除磁盘上的锁目录
  const held = new FileLock(join(root, 'b.txt'), { leaseMs: 1_000 });
  assert.equal(held.tryAcquire(), true);
  assert.equal(held.renew(), true);
  held.release();
  assert.equal(held.renew(), false);
});

test('FileLock：拿到锁后 owner.json 被换 token ⇒ renew/assertHeld/release 全部放弃本地 token', () => {
  const target = join(root, 'c.txt');
  const lock = new FileLock(target);
  assert.equal(lock.tryAcquire(), true);
  const lockDir = `${target}.lock`;
  const owner = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8')) as { token: number; at: number; pid: number; host: string };
  writeFileSync(
    join(lockDir, 'owner.json'),
    JSON.stringify({ ...owner, token: owner.token + 5, at: 0 }),
  );
  assert.equal(lock.renew(), false, '锁被接管后续租必须失败');
  assert.equal(lock.tryAcquire(), true, '本地 token 已放弃，可接管过期锁');
  const onDisk = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8')) as { token: number };
  writeFileSync(
    join(lockDir, 'owner.json'),
    JSON.stringify({ ...onDisk, token: onDisk.token + 100, at: 0 }),
  );
  lock.release(); // 被接管：只放弃 token，不删别人的目录
  assert.ok(readFileSync(join(lockDir, 'owner.json'), 'utf8').length > 0);
});

test('FileLock：接管过期锁（无 owner.json ⇒ 目录 mtime 兜底）并保持 token 单调', () => {
  const target = join(root, 'd.txt');
  const lockDir = `${target}.lock`;
  mkdirSync(lockDir);
  ageLockDir(lockDir);
  const lock = new FileLock(target, { leaseMs: 1 });
  const holder = lock.holder();
  assert.equal(holder, undefined);
  assert.equal(lock.tryAcquire(), true, '过期锁应被接管');
  assert.ok(lock.holder()?.token !== undefined);
  lock.release();
});

test('FileLock：接管时 rename 失败（别人先接管）⇒ tryAcquire 返回 false', () => {
  const target = join(root, 'e.txt');
  const lockDir = `${target}.lock`;
  mkdirSync(lockDir);
  ageLockDir(lockDir);
  hooks.renameThrows = true;
  const lock = new FileLock(target, { leaseMs: 1 });
  assert.equal(lock.tryAcquire(), false);
});

test('FileLock：接管 rename 成功但重建 mkdir 失败 ⇒ false（不假装拿到锁）', () => {
  const target = join(root, 'f.txt');
  const lockDir = `${target}.lock`;
  mkdirSync(lockDir);
  ageLockDir(lockDir);
  hooks.mkdirThrowsOnSecond = true;
  const lock = new FileLock(target, { leaseMs: 1 });
  assert.equal(lock.tryAcquire(), false);
});

test('FileLock：isExpired 读目录 stat 失败 ⇒ 保守判未过期（不抢活锁）', () => {
  const target = join(root, 'g.txt');
  mkdirSync(`${target}.lock`);
  hooks.statThrows = true;
  const lock = new FileLock(target, { leaseMs: 1 });
  assert.equal(lock.tryAcquire(), false);
});

test('FileLock：owner.json 形态损坏 / 缺字段 ⇒ holder 为 undefined', () => {
  const target = join(root, 'h.txt');
  const lockDir = `${target}.lock`;
  mkdirSync(lockDir);
  writeFileSync(join(lockDir, 'owner.json'), 'not-json');
  const lock = new FileLock(target, { leaseMs: 100 });
  assert.equal(lock.holder(), undefined);
  writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({ token: 'x', at: 1 }));
  assert.equal(lock.holder(), undefined);
});

test('FileLock：登记持有者失败时拒绝加锁，恢复后可安全重试', () => {
  hooks.writeFileThrows = true;
  const lock = new FileLock(join(root, 'i.txt'));
  assert.equal(lock.tryAcquire(), false);
  assert.equal(lock.holder(), undefined);
  assert.throws(() => lock.assertHeld(), LockCompromisedError);
  lock.release();
  hooks.writeFileThrows = false;
  assert.ok(lock.tryAcquire());
  lock.release();
});

test('FileLock：已续租的持锁者 ⇒ 另一实例按 lease.<token> 心跳判未过期（不接管）', () => {
  const target = join(root, 'k.txt');
  const holder = new FileLock(target, { leaseMs: 60_000 });
  assert.equal(holder.tryAcquire(), true);
  assert.equal(holder.renew(), true);
  const contender = new FileLock(target, { leaseMs: 60_000 });
  assert.equal(contender.tryAcquire(), false, '续租心跳新鲜 ⇒ 不得判过期接管');
  holder.release();
});

test('FileLock：withLock 抢不到时在 waitMs 内降级为 false（覆盖同步退避自旋体）', () => {
  const target = join(root, 'j.txt');
  const holder = new FileLock(target, { leaseMs: 60_000 });
  assert.equal(holder.tryAcquire(), true);
  // waitMs 取宽：Windows 上单次 fs 调用可能就 >10ms，太窄会直接命中 deadline、进不到自旋体。
  const waiter = new FileLock(target, { waitMs: 200, sliceMs: 1, leaseMs: 60_000 });
  let ran = false;
  const ok = waiter.withLock(() => {
    ran = true;
  });
  assert.equal(ok, false);
  assert.equal(ran, false);
  holder.release();
});
