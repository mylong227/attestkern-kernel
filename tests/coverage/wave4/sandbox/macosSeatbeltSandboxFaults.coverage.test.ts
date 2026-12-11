/**
 * `MacOsSeatbeltSandbox` 的**文件系统故障**补测（wave4 / sandbox）。
 *
 * 构造期清扫与 `cleanup()` 的每个错误分支都是 best-effort：清扫失败/删除失败不影响隔离语义
 * （profile 在 OS 临时目录且 0600）。这些 catch 分支没有构造注入缝，只能替换 `node:fs` 的
 * 三个调用点来制造故障——**不执行任何 sandbox-exec**，也不改动真实系统文件（故障标志只让
 * 调用抛错，恢复后仍用真实实现清理）。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

const faults = vi.hoisted(() => ({ readdir: false, stat: false, rm: false }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readdirSync = actual.readdirSync as (...args: unknown[]) => unknown;
  const statSync = actual.statSync as (...args: unknown[]) => unknown;
  const rmSyncActual = actual.rmSync as (...args: unknown[]) => unknown;
  return {
    ...actual,
    readdirSync: (...args: unknown[]): unknown => {
      if (faults.readdir) throw new Error('readdir boom');
      return readdirSync(...args);
    },
    statSync: (...args: unknown[]): unknown => {
      if (faults.stat) throw new Error('stat boom');
      return statSync(...args);
    },
    rmSync: (...args: unknown[]): unknown => {
      if (faults.rm) throw new Error('rm boom');
      return rmSyncActual(...args);
    },
  };
});

import { MacOsSeatbeltSandbox } from '../../../../src/kernel/adapters/sandbox/macosSeatbeltSandbox.ts';

afterEach(() => {
  faults.readdir = false;
  faults.stat = false;
  faults.rm = false;
});

/** 在系统 tmp 下建一个带 seatbelt 前缀的目录并登记，finally 统一清理。 */
const created: string[] = [];
const makeDirectory = (label: string): string => {
  const path = join(tmpdir(), `attestkern-seatbelt-${label}-${process.pid}-${Date.now()}`);
  mkdirSync(path);
  created.push(path);
  return path;
};
const dispose = (): void => {
  for (const path of created) rmSync(path, { recursive: true, force: true });
  created.length = 0;
};

test('构造期：tmpdir readdir 抛错 ⇒ 清扫静默跳过，构造不失败', () => {
  faults.readdir = true;
  try {
    const sandbox = new MacOsSeatbeltSandbox('/ws');
    assert.equal(sandbox.name, 'macos-seatbelt');
  } finally {
    faults.readdir = false;
  }
  const path = makeDirectory('after-readdir-fault');
  try {
    new MacOsSeatbeltSandbox('/ws');
    assert.equal(existsSync(path), true);
  } finally {
    dispose();
  }
});

test('构造期：候选目录 stat 抛错 ⇒ 该候选跳过，其它候选继续判定', () => {
  const stale = makeDirectory('stat-fault-stale');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(stale, old, old);
  faults.stat = true;
  try {
    new MacOsSeatbeltSandbox('/ws');
    assert.equal(existsSync(stale), true, 'stat 失败时不得删除未知目录');
  } finally {
    faults.stat = false;
    dispose();
  }
});

test('构造期：陈旧目录 rm 抛错 ⇒ 被吞掉，不影响后续构造', () => {
  const stale = makeDirectory('rm-fault-stale');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(stale, old, old);
  faults.rm = true;
  try {
    new MacOsSeatbeltSandbox('/ws');
    assert.equal(existsSync(stale), true);
  } finally {
    faults.rm = false;
    dispose();
  }
});

test('cleanup：rm 抛错 ⇒ 吞掉且清空登记表（不改变裁决语义）', () => {
  const sandbox = new MacOsSeatbeltSandbox('/ws');
  const wrapped = sandbox.wrapCommand('echo hi', '/ws');
  const matched = /'sandbox-exec' '-f' '([^']+)'/u.exec(wrapped);
  assert.ok(matched !== null);
  const profilePath = matched[1] as string;
  faults.rm = true;
  try {
    sandbox.cleanup();
    assert.equal(existsSync(profilePath), true, '删除失败时文件仍在');
    sandbox.cleanup();
  } finally {
    faults.rm = false;
    rmSync(dirname(profilePath), { recursive: true, force: true });
  }
});
