/**
 * wave7 / cov-x：node:sqlite 不可用时的降级错误面。
 *
 * 通过 mock `node:module` 的 `createRequire` 让 `node:sqlite` 解析失败，
 * 断言 SqliteStorage 给出**可行动**的 fail-closed 错误，而不是裸 require 异常。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

vi.mock('node:module', () => ({
  createRequire: () => () => ({}),
}));

test('SqliteStorage：node:sqlite 缺失时抛出可行动的安装/替代指引', async () => {
  const { SqliteStorage } = await import('../../../../src/kernel/adapters/storage/sqliteStorage.ts');
  assert.throws(
    () => new SqliteStorage(':memory:'),
    /需要 node:sqlite 内置模块/u,
  );
});

test('SqliteStorage：模块导出缺少 DatabaseSync 时同样 fail-closed', async () => {
  vi.resetModules();
  const { SqliteStorage } = await import('../../../../src/kernel/adapters/storage/sqliteStorage.ts');
  assert.throws(
    () => new SqliteStorage(':memory:'),
    /需要 node:sqlite 内置模块/u,
  );
});
