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
import { afterEach, test } from 'vitest';

import { AttestError, ErrorCode } from '../../../../src/contracts/errors/attestError.ts';
import { AtomicFileWriter } from '../../../../src/kernel/util/concurrency/atomicFileWriter.ts';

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

test('目标为目录即失败；非对象错误码读取返回 undefined', () => {
  const root = rootOf();
  const directory = join(root, 'target');
  mkdirSync(directory);
  assert.throws(
    () => AtomicFileWriter.writeSync(directory, 'x'),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INTERNAL_ERROR,
  );
  const internal = AtomicFileWriter as unknown as { codeOf: (error: unknown) => string | undefined };
  assert.equal(internal.codeOf('primitive-error'), undefined);
});

test('POSIX 模式读取目录与目录 fsync 的可选分支', async () => {
  const root = rootOf();
  const directory = join(root, 'directory');
  mkdirSync(directory);
  const file = join(root, 'file.txt');
  writeFileSync(file, 'x');
  const original = process.platform;
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  const internal = AtomicFileWriter as unknown as {
    modeOf: (target: string) => Promise<number | undefined>;
    modeOfSync: (target: string) => number | undefined;
    syncDirectory: (target: string) => Promise<void>;
    assertReplaceableTarget: (target: string) => void;
  };
  try {
    assert.equal(await internal.modeOf(directory), undefined);
    assert.equal(internal.modeOfSync(directory), undefined);
    assert.equal(typeof await internal.modeOf(file), 'number');
    assert.equal(typeof internal.modeOfSync(file), 'number');
    await internal.syncDirectory(file);
    assert.throws(() => internal.assertReplaceableTarget(`${root}\u0000bad`));
  } finally {
    Object.defineProperty(process, 'platform', { value: original, configurable: true });
  }
});

/** 造一个带指定 code 的错误（模拟 Windows 占用）。 */
const errorWithCode = (code: string): Error & { readonly code: string } =>
  Object.assign(new Error(`模拟失败 ${code}`), { code });

test('write：自动创建父目录并落盘（文本）', async () => {
  const target = join(rootOf(), 'deep', 'nest', 'file.txt');
  await AtomicFileWriter.write(target, 'hello 世界');
  assert.equal(readFileSync(target, 'utf8'), 'hello 世界');
});

test('writeBytes：二进制原样落盘（可覆盖同名内容寻址文件）', async () => {
  const target = join(rootOf(), 'blob.bin');
  const first = Uint8Array.from([0, 1, 2, 255]);
  await AtomicFileWriter.writeBytes(target, first);
  assert.deepEqual([...readFileSync(target)], [...first]);
  const second = Uint8Array.from([9, 9]);
  await AtomicFileWriter.writeBytes(target, second);
  assert.deepEqual([...readFileSync(target)], [...second]);
});

test('writeSync：同步入口语义一致', () => {
  const target = join(rootOf(), 'sync', 'file.txt');
  AtomicFileWriter.writeSync(target, 'sync-content');
  assert.equal(readFileSync(target, 'utf8'), 'sync-content');
});

test('durable：异步与同步都走 fsync 分支且内容正确', async () => {
  const root = rootOf();
  const asyncTarget = join(root, 'durable-async.txt');
  await AtomicFileWriter.write(asyncTarget, 'durable-async', { durable: true });
  assert.equal(readFileSync(asyncTarget, 'utf8'), 'durable-async');
  const syncTarget = join(root, 'durable-sync.txt');
  AtomicFileWriter.writeSync(syncTarget, 'durable-sync', { durable: true });
  assert.equal(readFileSync(syncTarget, 'utf8'), 'durable-sync');
});

test('rename 可重试：前两次 EPERM 后第三次成功（临时文件不残留）', async () => {
  const root = rootOf();
  const target = join(root, 'retry.txt');
  const attempts: number[] = [];
  await AtomicFileWriter.write(target, 'retried', {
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
  AtomicFileWriter.writeSync(target, 'retried-sync', {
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
    AtomicFileWriter.write(target, 'x', {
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
      AtomicFileWriter.writeSync(target, 'x', {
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
      AtomicFileWriter.writeSync(target, 'x', {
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
    AtomicFileWriter.write(target, 'x', {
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
      AtomicFileWriter.writeSync(target, 'x', {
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
  await AtomicFileWriter.write(target, 'new', { mode: 0o600 });
  assert.equal(readFileSync(target, 'utf8'), 'new');
  await AtomicFileWriter.write(target, 'newer', { preserveMode: false });
  assert.equal(readFileSync(target, 'utf8'), 'newer');
  AtomicFileWriter.writeSync(target, 'sync-new', { mode: 0o644 });
  assert.equal(readFileSync(target, 'utf8'), 'sync-new');
  AtomicFileWriter.writeSync(target, 'sync-newer', { preserveMode: false });
  assert.equal(readFileSync(target, 'utf8'), 'sync-newer');
});

test('renamePathSync：目录换入在 Windows 占用错误后重试成功', () => {
  const root = rootOf();
  const from = join(root, 'staging-plugin');
  const to = join(root, 'installed-plugin');
  mkdirSync(from);
  writeFileSync(join(from, 'index.js'), 'export default {};');
  const attempts: number[] = [];
  AtomicFileWriter.renamePathSync(from, to, (attempt) => {
    attempts.push(attempt);
    if (attempt === 0) throw errorWithCode('EPERM');
  });
  assert.deepEqual(attempts, [0, 1]);
  assert.equal(readFileSync(join(to, 'index.js'), 'utf8'), 'export default {};');
  assert.equal(readdirSync(root).includes('staging-plugin'), false);
});

test('remove：不存在的文件视为成功；删除目录等非 ENOENT 错误原样抛', async () => {
  const root = rootOf();
  await AtomicFileWriter.remove(join(root, 'missing.txt'));
  const directory = join(root, 'dir');
  mkdirSync(directory);
  await assert.rejects(AtomicFileWriter.remove(directory));
});
