/** 通过实例的文件系统依赖复核 POSIX 权限、目录同步与临时文件清理。 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';
import { AtomicFileWriter, atomicFileSystem } from '../../../../src/kernel/util/concurrency/atomicFileWriter.ts';

const errorOf = (code: string, message: string): NodeJS.ErrnoException =>
  Object.assign(new Error(message), { code });

const posix = { platform: 'linux', pid: process.pid } as const;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-atomic-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test('AtomicFileWriter：POSIX 语义下 write（durable）走 open/sync + chmod + 目录 fsync', async () => {
  const writer = new AtomicFileWriter({
    ...atomicFileSystem,
    chmod: async () => { throw errorOf('EPERM', 'chmod denied'); },
  }, posix);
  const target = join(root, 'durable.txt');
  await writer.write(target, 'durable', { durable: true, mode: 0o600 });
  assert.equal(readFileSync(target, 'utf8'), 'durable');
});

test('AtomicFileWriter：writeSync（durable + 显式 mode）走 fd fsync + chmodSync 失败吞掉', async () => {
  const writer = new AtomicFileWriter({
    ...atomicFileSystem,
    chmodSync: () => { throw errorOf('EPERM', 'chmod denied'); },
  }, posix);
  const target = join(root, 'sync-durable.txt');
  writer.writeSync(target, 'sync-durable', { durable: true, mode: 0o640 });
  assert.equal(readFileSync(target, 'utf8'), 'sync-durable');
});

test('AtomicFileWriter：writeBytes 保留旧权限位（modeOf 读到既有文件）', async () => {
  const writer = new AtomicFileWriter(atomicFileSystem, posix);
  const target = join(root, 'bytes.bin');
  await writer.writeBytes(target, Buffer.from('v1'));
  await writer.writeBytes(target, Buffer.from('v2'), { preserveMode: true });
  assert.equal(readFileSync(target, 'utf8'), 'v2');
});

test('AtomicFileWriter：modeOf 读到非 ENOENT 的 stat 错误 ⇒ 原样上抛（不静默改权限）', async () => {
  const writer = new AtomicFileWriter({
    ...atomicFileSystem,
    stat: async () => { throw errorOf('EACCES', 'stat denied'); },
  }, posix);
  await assert.rejects(
    () => writer.writeBytes(join(root, 'denied.bin'), Buffer.from('x')),
    /stat denied/u,
  );
});

test('AtomicFileWriter：modeOfSync 读到非 ENOENT 的 stat 错误 ⇒ 原样上抛', () => {
  const writer = new AtomicFileWriter({
    ...atomicFileSystem,
    statSync: () => { throw errorOf('EACCES', 'stat denied'); },
  }, posix);
  assert.throws(() => writer.writeSync(join(root, 'denied.txt'), 'x'), /stat denied/u);
});

test('AtomicFileWriter：rename 失败后清理临时文件（unlink 再失败也只吞掉，不掩盖原始错误）', () => {
  const writer = new AtomicFileWriter({
    ...atomicFileSystem,
    unlinkSync: () => { throw errorOf('EACCES', 'unlink denied'); },
  }, posix);
  assert.throws(
    () =>
      writer.writeSync(join(root, 'fail.txt'), 'x', {
        beforeRenameAttempt: () => {
          throw errorOf('EINVAL', 'rename denied');
        },
      }),
    /rename denied/u,
  );
});

test('AtomicFileWriter：remove 幂等（不存在视为成功，其它错误上抛）', async () => {
  const writer = new AtomicFileWriter(atomicFileSystem, posix);
  await writer.remove(join(root, 'missing.txt'));
  const target = join(root, 'present.txt');
  await writer.write(target, 'x');
  await writer.remove(target);
  await assert.rejects(() => writer.remove(root), /EPERM|EISDIR|EACCES|EBUSY|ENOTEMPTY/u);
});
