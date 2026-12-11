/**
 * 覆盖补测：`util/pathLock.ts` 的**竞态分支**（只 mock `node:fs.statSync`）。
 *
 * `isStale` 里 `statSync` 抛错代表「锁文件在 existsSync 与 statSync 之间被删除」：
 * 必须视为陈旧让调用方重试创建，而不是把异常抛给上层。该竞态无法用真实 fs 稳定复现，
 * 故在此文件把 `statSync` 包一层可控开关，其余 fs 调用全部走真实实现。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ statThrows: false, writeThrows: false, hideLock: false }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const statSync = ((...args: Parameters<typeof actual.statSync>): ReturnType<typeof actual.statSync> => {
    if (state.statThrows) {
      const error = Object.assign(new Error('lock file vanished'), { code: 'ENOENT' });
      throw error;
    }
    return actual.statSync(...args);
  }) as typeof actual.statSync;
  const writeSync = ((...args: Parameters<typeof actual.writeSync>): ReturnType<typeof actual.writeSync> => {
    if (state.writeThrows) {
      const error = Object.assign(new Error('no space left'), { code: 'ENOSPC' });
      throw error;
    }
    return actual.writeSync(...args);
  }) as typeof actual.writeSync;
  const existsSync = (path: Parameters<typeof actual.existsSync>[0]): boolean => {
    if (state.hideLock && String(path).endsWith('.lock')) return false;
    return actual.existsSync(path);
  };
  return { ...actual, statSync, writeSync, existsSync };
});

import { PathLock, PathLockHeldError } from '../../../../src/kernel/util/pathLock.ts';

const roots: string[] = [];

const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-n-pathlock-race-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

test('isStale：statSync 抛错（锁文件竞态消失）⇒ 视为陈旧，isHeld 为 false', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lockPath = `${target}.lock`;
  mkdirSync(dirname(lockPath), { recursive: true });
  writeFileSync(
    lockPath,
    `${JSON.stringify({
      pid: process.pid,
      host: 'self',
      at: new Date().toISOString(),
      resource: target,
    })}\n`,
    'utf8',
  );

  const lock = new PathLock(target);
  assert.equal(lock.isHeld(), true);
  state.statThrows = true;
  try {
    assert.equal(lock.isHeld(), false);
    // acquire：读到的锁被判陈旧 ⇒ 删除后重建成功。
    const info = lock.acquire();
    assert.equal(info.pid, process.pid);
  } finally {
    state.statThrows = false;
  }
  lock.release();
});

test('acquire：锁文件在 tryCreate 与 readHolder 之间消失 ⇒ 拒绝并报 unknown 持有者', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lockPath = `${target}.lock`;
  mkdirSync(dirname(lockPath), { recursive: true });
  writeFileSync(lockPath, '{}\n', 'utf8');

  state.hideLock = true;
  try {
    assert.throws(
      () => new PathLock(target).acquire(),
      (error: unknown) =>
        error instanceof PathLockHeldError &&
        error.message.includes('pid=unknown') &&
        error.message.includes('host=unknown') &&
        error.message.includes('at=unknown'),
    );
    rmSync(lockPath, { force: true });
  } finally {
    state.hideLock = false;
  }
});

test('tryCreate：openSync 成功后 writeSync 失败 ⇒ finally 关闭 fd 并抛原始错误', () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  state.writeThrows = true;
  try {
    assert.throws(
      () => new PathLock(target).acquire(),
      (error: unknown) =>
        !(error instanceof PathLockHeldError) &&
        (error as NodeJS.ErrnoException).code === 'ENOSPC',
    );
  } finally {
    state.writeThrows = false;
  }
  rmSync(`${target}.lock`, { force: true });
});
