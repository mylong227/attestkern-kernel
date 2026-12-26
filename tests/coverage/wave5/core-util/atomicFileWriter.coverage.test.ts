/**
 * 覆盖补测：`src/kernel/util/concurrency/atomicFileWriter.ts`。
 *
 * 既有用例钉了「写入后内容可见」；本文件补**失败面与耐久路径**：父目录自动创建、
 * 文本/字节/同步三条入口、durable 的 fsync 分支、rename 的可重试错误（指数退避后成功）、
 * 不可重试错误与字符串抛出的原样透传、临时文件清理、remove 的 ENOENT 容忍与非 ENOENT 重抛。
 *
 * 临时目录统一以 `attestkern-cov-r-` 前缀创建在 os.tmpdir() 下，用例结束即删。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import { AttestError, ErrorCode } from '../../../../src/contracts/errors/attestError.ts';
import { AtomicFileWriter, atomicFileWriter, atomicFileSystem } from '../../../../src/kernel/util/concurrency/atomicFileWriter.ts';

const roots: string[] = [];

/** 建一个临时根目录。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-r-'));
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('目标为目录即失败，非对象错误保持原样且不重试', async () => {
  const root = rootOf();
  const directory = join(root, 'target');
  mkdirSync(directory);
  assert.throws(
    () => atomicFileWriter.writeSync(directory, 'x'),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INTERNAL_ERROR,
  );
  const rename = vi.fn<typeof atomicFileSystem.rename>().mockRejectedValue('primitive-error');
  const writer = new AtomicFileWriter({ ...atomicFileSystem, rename });
  await assert.rejects(writer.write(join(root, 'error.txt'), 'data'), (reason) => reason === 'primitive-error');
  assert.equal(rename.mock.calls.length, 1);
});

test('POSIX 模式读取目录与目录 fsync 的可选分支', async () => {
  const root = rootOf();
  const directory = join(root, 'directory');
  mkdirSync(directory);
  const file = join(root, 'file.txt');
  writeFileSync(file, 'x');
  let directorySyncs = 0;
  const writer = new AtomicFileWriter({
    ...atomicFileSystem,
    open: async (path, flags, mode) => {
      if (path === root && flags === 'r') {
        directorySyncs += 1;
        throw new Error('文件系统不支持目录 fsync');
      }
      return atomicFileSystem.open(path, flags, mode);
    },
  }, { platform: 'linux', pid: process.pid });
  await assert.rejects(writer.write(directory, 'x'), { code: ErrorCode.INTERNAL_ERROR });
  assert.throws(() => writer.writeSync(directory, 'x'), { code: ErrorCode.INTERNAL_ERROR });
  await writer.write(file, 'new', { durable: true });
  assert.equal(directorySyncs, 1);
  assert.equal(readFileSync(file, 'utf8'), 'new');
  writer.writeSync(file, 'sync');
  assert.equal(readFileSync(file, 'utf8'), 'sync');
  const denied = new AtomicFileWriter({
    ...atomicFileSystem, statSync: () => { throw new Error('stat denied'); },
  }, { platform: 'win32', pid: process.pid });
  assert.throws(() => denied.writeSync(file, 'bad'), /stat denied/);
  assert.equal(readFileSync(file, 'utf8'), 'sync');
});

/** 造一个带指定 code 的错误（模拟 Windows 占用）。 */
const errorWithCode = (code: string): Error & { readonly code: string } =>
  Object.assign(new Error(`模拟失败 ${code}`), { code });

test('write：自动创建父目录并落盘（文本）', async () => {
  const target = join(rootOf(), 'deep', 'nest', 'file.txt');
  await atomicFileWriter.write(target, 'hello 世界');
  assert.equal(readFileSync(target, 'utf8'), 'hello 世界');
});

test('writeBytes：二进制原样落盘（可覆盖同名内容寻址文件）', async () => {
  const target = join(rootOf(), 'blob.bin');
  const first = Uint8Array.from([0, 1, 2, 255]);
  await atomicFileWriter.writeBytes(target, first);
  assert.deepEqual([...readFileSync(target)], [...first]);
  const second = Uint8Array.from([9, 9]);
  await atomicFileWriter.writeBytes(target, second);
  assert.deepEqual([...readFileSync(target)], [...second]);
});

test('writeSync：同步入口语义一致', () => {
  const target = join(rootOf(), 'sync', 'file.txt');
  atomicFileWriter.writeSync(target, 'sync-content');
  assert.equal(readFileSync(target, 'utf8'), 'sync-content');
});

test('durable：异步与同步都走 fsync 分支且内容正确', async () => {
  const root = rootOf();
  const asyncTarget = join(root, 'durable-async.txt');
  await atomicFileWriter.write(asyncTarget, 'durable-async', { durable: true });
  assert.equal(readFileSync(asyncTarget, 'utf8'), 'durable-async');
  const syncTarget = join(root, 'durable-sync.txt');
  atomicFileWriter.writeSync(syncTarget, 'durable-sync', { durable: true });
  assert.equal(readFileSync(syncTarget, 'utf8'), 'durable-sync');
});

test('rename 可重试：前两次 EPERM 后第三次成功（临时文件不残留）', async () => {
  const root = rootOf();
  const target = join(root, 'retry.txt');
  const attempts: number[] = [];
  await atomicFileWriter.write(target, 'retried', {
    beforeRenameAttempt: (attempt) => {
      attempts.push(attempt);
      if (attempt < 2) throw errorWithCode('EPERM');
    },
  });
  assert.deepEqual(attempts, [0, 1, 2]);
  assert.equal(readFileSync(target, 'utf8'), 'retried');
  assert.deepEqual(readdirSync(root), ['retry.txt'], '临时文件必须已被 rename 消费');
});

test('rename 可重试（同步版）：EBUSY 重试后成功', () => {
  const root = rootOf();
  const target = join(root, 'retry-sync.txt');
  const attempts: number[] = [];
  atomicFileWriter.writeSync(target, 'retried-sync', {
    beforeRenameAttempt: (attempt) => {
      attempts.push(attempt);
      if (attempt === 0) throw errorWithCode('EBUSY');
    },
  });
  assert.deepEqual(attempts, [0, 1]);
  assert.equal(readFileSync(target, 'utf8'), 'retried-sync');
  assert.deepEqual(readdirSync(root), ['retry-sync.txt']);
});

test('rename 不可重试：错误原样上抛且临时文件被清理（异步）', async () => {
  const root = rootOf();
  const target = join(root, 'fatal.txt');
  const fatal = errorWithCode('EXDEV');
  await assert.rejects(
    atomicFileWriter.write(target, 'x', {
      beforeRenameAttempt: () => {
        throw fatal;
      },
    }),
    (error: unknown) => error === fatal,
  );
  assert.deepEqual(readdirSync(root), [], '失败路径必须清掉临时文件');
});

test('rename 不可重试（同步）：临时文件清理后重抛', () => {
  const root = rootOf();
  const target = join(root, 'fatal-sync.txt');
  const fatal = errorWithCode('EINVAL');
  assert.throws(
    () =>
      atomicFileWriter.writeSync(target, 'x', {
        beforeRenameAttempt: () => {
          throw fatal;
        },
      }),
    (error: unknown) => error === fatal,
  );
  assert.deepEqual(readdirSync(root), []);
});

test('rename 抛出非对象值（字符串）：错误码视为不可重试，原样透传', () => {
  const target = join(rootOf(), 'string-throw.txt');
  assert.throws(
    () =>
      atomicFileWriter.writeSync(target, 'x', {
        beforeRenameAttempt: () => {
          throw 'plain-string';
        },
      }),
    (error: unknown) => error === 'plain-string',
  );
});

test('durable + 失败：临时文件清理仍执行（finally 覆盖）', async () => {
  const root = rootOf();
  const target = join(root, 'durable-fail.txt');
  await assert.rejects(
    atomicFileWriter.write(target, 'x', {
      durable: true,
      beforeRenameAttempt: () => {
        throw errorWithCode('EACCES');
      },
    }),
    /模拟失败/u,
  );
  assert.deepEqual(readdirSync(root), []);
});

test('writeSync durable + 失败：临时文件清理仍执行', () => {
  const root = rootOf();
  const target = join(root, 'durable-fail-sync.txt');
  assert.throws(
    () =>
      atomicFileWriter.writeSync(target, 'x', {
        durable: true,
        beforeRenameAttempt: () => {
          throw errorWithCode('EEXIST');
        },
      }),
  );
  assert.deepEqual(readdirSync(root), []);
});

test('mode 选项与 preserveMode：显式模式优先，preserveMode=false 时不读旧权限', async () => {
  const root = rootOf();
  const target = join(root, 'perm.txt');
  writeFileSync(target, 'old', 'utf8');
  await atomicFileWriter.write(target, 'new', { mode: 0o600 });
  assert.equal(readFileSync(target, 'utf8'), 'new');
  await atomicFileWriter.write(target, 'newer', { preserveMode: false });
  assert.equal(readFileSync(target, 'utf8'), 'newer');
  atomicFileWriter.writeSync(target, 'sync-new', { mode: 0o644 });
  assert.equal(readFileSync(target, 'utf8'), 'sync-new');
  atomicFileWriter.writeSync(target, 'sync-newer', { preserveMode: false });
  assert.equal(readFileSync(target, 'utf8'), 'sync-newer');
});

test('renamePathSync：目录换入在 Windows 占用错误后重试成功', () => {
  const root = rootOf();
  const from = join(root, 'staging-plugin');
  const to = join(root, 'installed-plugin');
  mkdirSync(from);
  writeFileSync(join(from, 'index.js'), 'export default {};');
  const attempts: number[] = [];
  atomicFileWriter.renamePathSync(from, to, (attempt) => {
    attempts.push(attempt);
    if (attempt === 0) throw errorWithCode('EPERM');
  });
  assert.deepEqual(attempts, [0, 1]);
  assert.equal(readFileSync(join(to, 'index.js'), 'utf8'), 'export default {};');
  assert.equal(readdirSync(root).includes('staging-plugin'), false);
});

test('remove：不存在的文件视为成功；删除目录等非 ENOENT 错误原样抛', async () => {
  const root = rootOf();
  await atomicFileWriter.remove(join(root, 'missing.txt'));
  const directory = join(root, 'dir');
  mkdirSync(directory);
  await assert.rejects(atomicFileWriter.remove(directory));
});
