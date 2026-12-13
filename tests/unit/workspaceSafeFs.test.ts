/**
 * WorkspaceSafeFs 判据：路径边界、大小上限、短读、目录/缺失/越界分类。
 *
 * 这是应用层 `SafeFs` 下沉后的共享实现；任何「工作区内读取」都必须在这里 fail-closed，
 * 不能靠调用方各自记忆 `WorkspaceGuard` 的语义。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { WorkspaceSafeFs } from '../../src/kernel/util/workspaceSafeFs.ts';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';

test('WorkspaceSafeFs：空根拒绝；stat 区分文件/目录/缺失', () => {
  assert.throws(
    () => WorkspaceSafeFs.of('   '),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
  const root = mkdtempSync(join(tmpdir(), 'kernel-safe-fs-'));
  try {
    writeFileSync(join(root, 'a.txt'), 'hello');
    mkdirSync(join(root, 'dir'));
    const fs = WorkspaceSafeFs.of(root);
    assert.equal(fs.resolve('a.txt'), join(root, 'a.txt'));
    assert.throws(() => fs.resolve('../escape'), /越界/u);
    const file = fs.stat('a.txt');
    assert.equal(file.ok, true);
    if (file.ok) {
      assert.equal(file.isFile, true);
      assert.equal(file.size, 5);
    }
    const dir = fs.stat('dir');
    assert.equal(dir.ok, true);
    if (dir.ok) assert.equal(dir.isFile, false);
    assert.deepEqual(fs.stat('missing.txt'), {
      ok: false,
      code: 'missing',
      message: 'not found: missing.txt',
    });
    assert.equal(fs.stat('').ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('WorkspaceSafeFs：读取按上限截断、目录与超限分类', () => {
  const root = mkdtempSync(join(tmpdir(), 'kernel-safe-fs-'));
  try {
    writeFileSync(join(root, 'a.txt'), 'hello world');
    mkdirSync(join(root, 'dir'));
    const fs = WorkspaceSafeFs.of(root, { hardReadCap: 16 });
    const full = fs.read('a.txt');
    assert.equal(full.ok, true);
    if (full.ok) {
      assert.equal(full.buffer.toString('utf8'), 'hello world');
      assert.equal(full.size, 11);
    }
    const partial = fs.read('a.txt', 4);
    assert.equal(partial.ok, true);
    if (partial.ok) assert.equal(partial.buffer.toString('utf8'), 'hell');
    const text = fs.readText('a.txt', 4);
    assert.equal(text.ok, true);
    if (text.ok) {
      assert.equal(text.text, 'hell');
      assert.equal(text.truncated, true);
      assert.equal(text.size, 11);
    }
    assert.equal(fs.read('dir').ok, false);
    assert.equal(fs.read('a.txt', 0).ok, true);
    assert.deepEqual(fs.read('missing.txt'), {
      ok: false,
      code: 'missing',
      message: 'not found: missing.txt',
    });
    assert.equal(fs.readText('missing.txt').ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('WorkspaceSafeFs：超过硬上限拒绝整读', () => {
  const root = mkdtempSync(join(tmpdir(), 'kernel-safe-fs-'));
  try {
    writeFileSync(join(root, 'big.txt'), '123456789');
    const fs = WorkspaceSafeFs.of(root, { hardReadCap: 4 });
    const result = fs.read('big.txt');
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'too_large');
    const text = fs.readText('big.txt');
    assert.equal(text.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('WorkspaceSafeFs：错误分类助手覆盖 io_error/ENOENT/越界', () => {
  const io = WorkspaceSafeFs.ioFailure({ code: 'EACCES' }, 'x');
  assert.equal(io.ok, false);
  if (!io.ok) assert.equal(io.code, 'io_error');
  const missing = WorkspaceSafeFs.ioFailure({ code: 'ENOTDIR' }, 'x');
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.code, 'missing');
  const path = WorkspaceSafeFs.pathFailure(new Error('boom'), 'x');
  const pathText = WorkspaceSafeFs.pathFailure('boom', 'x');
  assert.equal(pathText.ok, false);
  const ioText = WorkspaceSafeFs.ioFailure('boom', 'x');
  const ioError = WorkspaceSafeFs.ioFailure(new Error('boom'), 'x');
  assert.equal(ioError.ok, false);
  assert.equal(ioText.ok, false);
  assert.equal(path.ok, false);
  if (!path.ok) assert.equal(path.code, 'io_error');
});

test('WorkspaceSafeFs：非法 maxBytes 回落到硬上限', () => {
  const root = mkdtempSync(join(tmpdir(), 'kernel-safe-fs-'));
  try {
    writeFileSync(join(root, 'a.txt'), 'hello');
    const fs = WorkspaceSafeFs.of(root, { hardReadCap: 8 });
    const nan = fs.read('a.txt', Number.NaN);
    assert.equal(nan.ok, true);
    if (nan.ok) assert.equal(nan.buffer.toString('utf8'), 'hello');
    const text = fs.readText('a.txt', Number.NaN);
    assert.equal(text.ok, true);
    if (text.ok) assert.equal(text.truncated, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('WorkspaceSafeFs：越界与符号链接逃逸返回 outside_workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'kernel-safe-fs-'));
  const outside = mkdtempSync(join(tmpdir(), 'kernel-safe-fs-out-'));
  try {
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    const fs = WorkspaceSafeFs.of(root);
    assert.equal(fs.stat('../secret.txt').ok, false);
    if (!fs.stat('../secret.txt').ok) {
      assert.equal((fs.stat('../secret.txt') as { code: string }).code, 'outside_workspace');
    }
    try {
      symlinkSync(outside, join(root, 'escape'), 'junction');
      const escaped = fs.read('escape/secret.txt');
      assert.equal(escaped.ok, false);
      if (!escaped.ok) assert.equal(escaped.code, 'outside_workspace');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'ENOTSUP') throw error;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});