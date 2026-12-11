/**
 * wave8 / core：`AtomicFileWriter` 的 POSIX 权限/耐久性与失败清理窄路径。
 *
 * 平台面：用 `process.platform` 桩把 POSIX 分支拉到本机（Windows）执行——这些分支在
 * 生产 Windows 上确实不跑，但代码可达性必须由判据钉住，不能靠「平台不同所以不测」。
 * `node:fs` / `node:fs/promises` 以默认透传 + 指定调用抛错的桩替换（只在本文件生效）。
 * 临时目录前缀 `attestkern-cov-aa-`。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  asyncStatError: undefined as NodeJS.ErrnoException | undefined,
  syncStatError: undefined as NodeJS.ErrnoException | undefined,
  asyncChmodThrows: false,
  syncChmodThrows: false,
  unlinkThrows: false,
}));

/** 造一个带 code 的错误。 */
const errorOf = (code: string, message: string): NodeJS.ErrnoException =>
  Object.assign(new Error(message), { code });

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    statSync: (path: string): import('node:fs').Stats => {
      if (hooks.syncStatError !== undefined) throw hooks.syncStatError;
      return actual.statSync(path);
    },
    chmodSync: (path: string, mode: number): void => {
      if (hooks.syncChmodThrows) throw errorOf('EPERM', 'chmod denied');
      actual.chmodSync(path, mode);
    },
    unlinkSync: (path: string): void => {
      if (hooks.unlinkThrows) throw errorOf('EACCES', 'unlink denied');
      actual.unlinkSync(path);
    },
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: async (path: string): Promise<import('node:fs').Stats> => {
      if (hooks.asyncStatError !== undefined) throw hooks.asyncStatError;
      return actual.stat(path);
    },
    chmod: async (path: string, mode: number): Promise<void> => {
      if (hooks.asyncChmodThrows) throw errorOf('EPERM', 'chmod denied');
      await actual.chmod(path, mode);
    },
  };
});

import { AtomicFileWriter } from '../../../../src/kernel/util/concurrency/atomicFileWriter.ts';

let root: string;
let platformSpy: ReturnType<typeof vi.spyOn> | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-atomic-'));
  hooks.asyncStatError = undefined;
  hooks.syncStatError = undefined;
  hooks.asyncChmodThrows = false;
  hooks.syncChmodThrows = false;
  hooks.unlinkThrows = false;
  platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
});

afterEach(() => {
  platformSpy?.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

test('AtomicFileWriter：POSIX 语义下 write（durable）走 open/sync + chmod + 目录 fsync', async () => {
  const target = join(root, 'durable.txt');
  hooks.asyncChmodThrows = true; // chmod 失败只能吞掉（权限保留是尽力而为）
  await AtomicFileWriter.write(target, 'durable', { durable: true, mode: 0o600 });
  assert.equal(readFileSync(target, 'utf8'), 'durable');
});

test('AtomicFileWriter：writeSync（durable + 显式 mode）走 fd fsync + chmodSync 失败吞掉', async () => {
  const target = join(root, 'sync-durable.txt');
  hooks.syncChmodThrows = true;
  AtomicFileWriter.writeSync(target, 'sync-durable', { durable: true, mode: 0o640 });
  assert.equal(readFileSync(target, 'utf8'), 'sync-durable');
});

test('AtomicFileWriter：writeBytes 保留旧权限位（modeOf 读到既有文件）', async () => {
  const target = join(root, 'bytes.bin');
  await AtomicFileWriter.writeBytes(target, Buffer.from('v1'));
  await AtomicFileWriter.writeBytes(target, Buffer.from('v2'), { preserveMode: true });
  assert.equal(readFileSync(target, 'utf8'), 'v2');
});

test('AtomicFileWriter：modeOf 读到非 ENOENT 的 stat 错误 ⇒ 原样上抛（不静默改权限）', async () => {
  hooks.asyncStatError = errorOf('EACCES', 'stat denied');
  await assert.rejects(
    () => AtomicFileWriter.writeBytes(join(root, 'denied.bin'), Buffer.from('x')),
    /stat denied/u,
  );
});

test('AtomicFileWriter：modeOfSync 读到非 ENOENT 的 stat 错误 ⇒ 原样上抛', () => {
  hooks.syncStatError = errorOf('EACCES', 'stat denied');
  assert.throws(() => AtomicFileWriter.writeSync(join(root, 'denied.txt'), 'x'), /stat denied/u);
});

test('AtomicFileWriter：rename 失败后清理临时文件（unlink 再失败也只吞掉，不掩盖原始错误）', () => {
  hooks.unlinkThrows = true;
  assert.throws(
    () =>
      AtomicFileWriter.writeSync(join(root, 'fail.txt'), 'x', {
        beforeRenameAttempt: () => {
          throw errorOf('EINVAL', 'rename denied');
        },
      }),
    /rename denied/u,
  );
});

test('AtomicFileWriter：remove 幂等（不存在视为成功，其它错误上抛）', async () => {
  await AtomicFileWriter.remove(join(root, 'missing.txt'));
  const target = join(root, 'present.txt');
  await AtomicFileWriter.write(target, 'x');
  await AtomicFileWriter.remove(target);
  await assert.rejects(() => AtomicFileWriter.remove(root), /EPERM|EISDIR|EACCES|EBUSY|ENOTEMPTY/u);
});
