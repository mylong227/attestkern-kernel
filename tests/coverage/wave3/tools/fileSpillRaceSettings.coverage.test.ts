/**
 * 覆盖补测（竞态分支）：`adapters/spill/fileSpill.ts` 的 `collect()` 容错路径。
 *
 * 真实文件系统上「readdir 之后 stat/rm 失败」只可能来自并发删除/权限变化，无法确定性触发；
 * 本文件把 `node:fs/promises` 的 readdir/stat/rm 换成脚本桩，专门钉住：
 * - stat 失败的条目跳过（本次不回收，不影响其余）；
 * - rm 失败的条目不中断整体回收（计入 unremovable，仍占保留名额）。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const fsState = vi.hoisted(() => ({
  readdir: vi.fn(),
  stat: vi.fn(),
  rm: vi.fn(),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: (...args: unknown[]): unknown => fsState.readdir(...args),
    stat: (...args: unknown[]): unknown => fsState.stat(...args),
    rm: (...args: unknown[]): unknown => fsState.rm(...args),
  };
});

const { FileSpill } = await import('../../../../src/kernel/adapters/spill/fileSpill.ts');

test('collect：stat 失败跳过该条；rm 失败跳过并继续（不中断回收）', async () => {
  fsState.readdir.mockResolvedValue(['gone.txt', 'old.txt', 'new.txt']);
  fsState.stat.mockImplementation((file: unknown) => {
    if (String(file).endsWith('gone.txt')) {
      return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    }
    return Promise.resolve({
      mtimeMs: String(file).endsWith('old.txt') ? 1 : 2,
      size: 600,
    });
  });
  fsState.rm.mockImplementation((file: unknown) => {
    if (String(file).endsWith('old.txt')) {
      return Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    }
    return Promise.resolve(undefined);
  });

  const spill = new FileSpill('/virtual/spill', { maxFiles: 0, maxBytes: 1_000 });
  const removed = await spill.collect();

  assert.equal(removed, 0, '唯一可删条目删不掉 ⇒ 回收数 0');
  assert.equal(fsState.readdir.mock.calls.length, 1);
  assert.equal(fsState.stat.mock.calls.length, 3, '每个条目都尝试 stat');
  assert.equal(fsState.rm.mock.calls.length, 1, '只对最旧的可删条目尝试 rm');
  assert.match(String(fsState.rm.mock.calls[0]?.[0]), /old\.txt$/u);
});

test('collect：无可删条目（只剩一份）⇒ 不调用 rm', async () => {
  fsState.readdir.mockResolvedValue(['only.txt']);
  fsState.stat.mockResolvedValue({ mtimeMs: 1, size: 9_999 });
  fsState.rm.mockReset();
  const spill = new FileSpill('/virtual/spill', { maxBytes: 1 });
  assert.equal(await spill.collect(), 0);
  assert.equal(fsState.rm.mock.calls.length, 0);
});
