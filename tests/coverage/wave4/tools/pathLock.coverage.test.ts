/**
 * 覆盖补测：`governance/pathLock.ts`（跨进程互斥锁）。
 *
 * 全部在真实临时目录里跑（前缀 `attestkern-cov-n-`），不 mock fs：
 * - acquire：`wx` 独占创建、懒建目录、存活持有者拒绝（fail-closed）、
 *   年龄陈旧接管、PID 已死接管、半截写入哨兵立即接管；
 * - release：只删本机本进程的锁（他机同名 PID / 他进程都不越权）；
 * - isHeld：缺失 / 存活 / 陈旧三态；
 * - tryCreate：EEXIST ⇒ false，其它磁盘/权限错误照常抛出（不静默当占用）。
 */
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

import { PathLock, PathLockHeldError } from '../../../../src/kernel/governance/pathLock.ts';

const STALE_AGE_MS = 7 * 60 * 60 * 1000;

// 局部别名：`assert.throws` 的校验器里要拿构造器做 instanceof 判定。
const PathLockHeldErrorAlias = PathLockHeldError;


const roots: string[] = [];

const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-n-pathlock-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

const lockFileOf = (target: string): string => `${target}.lock`;

const writeLock = (target: string, info: unknown): string => {
  mkdirSync(dirname(lockFileOf(target)), { recursive: true });
  writeFileSync(lockFileOf(target), `${JSON.stringify(info)}\n`, 'utf8');
  return lockFileOf(target);
};

const liveHolder = (): Record<string, unknown> => ({
  pid: process.pid,
  host: hostname(),
  at: new Date().toISOString(),
  resource: 'ignored',
});

test('acquire / release：创建自描述锁文件，释放只删自己的锁且幂等', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lock = new PathLock(target);

  assert.equal(lock.lockPath, `${target}.lock`);
  assert.equal(lock.isHeld(), false);

  const info = lock.acquire();
  assert.equal(info.pid, process.pid);
  assert.equal(info.host, hostname());
  assert.equal(info.resource, target);
  assert.match(info.at, /^\d{4}-\d{2}-\d{2}T/u);
  assert.equal(existsSync(lock.lockPath), true);
  assert.equal(lock.isHeld(), true);
  assert.deepEqual(JSON.parse(readFileSync(lock.lockPath, 'utf8')), info);

  lock.release();
  assert.equal(existsSync(lock.lockPath), false);
  assert.equal(lock.isHeld(), false);
  // 幂等：再释放一次不抛错。
  lock.release();
});

test('acquire：锁文件目录不存在时懒创建', () => {
  const root = tempRoot();
  const target = join(root, 'nested', 'deeper', 'ledger.jsonl');
  const lock = new PathLock(target);
  const info = lock.acquire();
  assert.equal(info.resource, target);
  assert.equal(existsSync(lock.lockPath), true);
  lock.release();
});

test('acquire：存活持有者 ⇒ PathLockHeldError（不排队）', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  writeLock(target, liveHolder());
  const lock = new PathLock(target);
  assert.throws(
    () => lock.acquire(),
    (error: unknown) =>
      error instanceof PathLockHeldErrorAlias &&
      error.code === 'PATH_LOCK_HELD' &&
      error.message.includes(`pid=${process.pid}`) &&
      error.message.includes(`host=${hostname()}`),
  );
});

test('acquire：年龄超过 6h 的陈旧锁被接管', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lockPath = writeLock(target, liveHolder());
  const old = new Date(Date.now() - STALE_AGE_MS);
  utimesSync(lockPath, old, old);

  const lock = new PathLock(target);
  const info = lock.acquire();
  assert.equal(info.pid, process.pid);
  const reread = JSON.parse(readFileSync(lockPath, 'utf8')) as { readonly at?: string };
  assert.notEqual(reread.at, old.toISOString());
});

test('acquire：同主机 PID 已死 ⇒ 立即接管（崩溃不永久锁死）', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  writeLock(target, { pid: 4242, host: hostname(), at: 'x', resource: 'ignored' });
  const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
    const error = Object.assign(new Error('no such process'), { code: 'ESRCH' });
    throw error;
  });
  try {
    const lock = new PathLock(target);
    const info = lock.acquire();
    assert.equal(info.pid, process.pid);
  } finally {
    killSpy.mockRestore();
  }
});

test('acquire：PID 探测 EPERM 视为存活 ⇒ 拒绝', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  writeLock(target, { pid: 4343, host: hostname(), at: 'x', resource: 'ignored' });
  const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
    const error = Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    throw error;
  });
  try {
    const lock = new PathLock(target);
    assert.throws(() => lock.acquire(), (error: unknown) => error instanceof PathLockHeldErrorAlias);
  } finally {
    killSpy.mockRestore();
  }
});

test('acquire：半截写入 / 空文件（哨兵 pid=-1）立即接管，不等 6h', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lockPath = writeLock(target, {});
  writeFileSync(lockPath, '{ half-written', 'utf8');

  const lock = new PathLock(target);
  const info = lock.acquire();
  assert.equal(info.pid, process.pid);

  // 空文件同样按哨兵处理。
  const second = join(root, 'second.jsonl');
  const secondLock = writeLock(second, {});
  writeFileSync(secondLock, '', 'utf8');
  const secondInfo = new PathLock(second).acquire();
  assert.equal(secondInfo.pid, process.pid);
});

test('release：他机同名 PID / 他进程持有时不删别人的锁', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lockPath = writeLock(target, {
    pid: process.pid,
    host: 'another-host',
    at: new Date().toISOString(),
    resource: target,
  });
  const lock = new PathLock(target);
  lock.release();
  assert.equal(existsSync(lockPath), true);

  writeLock(target, {
    pid: process.pid + 1,
    host: hostname(),
    at: new Date().toISOString(),
    resource: target,
  });
  lock.release();
  assert.equal(existsSync(lockPath), true);

  // 无锁时 release 幂等（remove 的 catch 分支）。
  const empty = new PathLock(join(root, 'missing.jsonl'));
  empty.release();
});

test('isHeld：缺失 / 年龄陈旧 / 存活三态', () => {
  const root = tempRoot();
  const missing = new PathLock(join(root, 'missing.jsonl'));
  assert.equal(missing.isHeld(), false);

  const staleTarget = join(root, 'stale.jsonl');
  const staleLock = writeLock(staleTarget, liveHolder());
  const old = new Date(Date.now() - STALE_AGE_MS);
  utimesSync(staleLock, old, old);
  assert.equal(new PathLock(staleTarget).isHeld(), false);

  const liveTarget = join(root, 'live.jsonl');
  writeLock(liveTarget, liveHolder());
  assert.equal(new PathLock(liveTarget).isHeld(), true);
});

test('tryCreate：非 EEXIST 的磁盘/路径错误必须抛出（不得当作被占用）', () => {
  const root = tempRoot();
  const regularFile = join(root, 'not-a-dir.txt');
  writeFileSync(regularFile, 'x', 'utf8');
  const lock = new PathLock(join(regularFile, 'ledger.jsonl'));
  assert.throws(
    () => lock.acquire(),
    (error: unknown) =>
      !(error instanceof PathLockHeldErrorAlias) &&
      typeof (error as NodeJS.ErrnoException).code === 'string',
  );
});
