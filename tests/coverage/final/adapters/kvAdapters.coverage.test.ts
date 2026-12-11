/**
 * final 收口 · `src/kernel/adapters/kv/**`：内存 / JSON 文件 / SQLite 三后端的 KvPort 契约。
 *
 * 文件后端只在 `attestkern-final-b-kv-` 临时目录里落盘；SQLite 用进程内临时库文件。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { JsonFileKv } from '../../../../src/kernel/adapters/kv/jsonFileKv.ts';
import { MemoryKv } from '../../../../src/kernel/adapters/kv/memoryKv.ts';
import { SqliteKv } from '../../../../src/kernel/adapters/kv/sqliteKv.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-final-b-kv-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MemoryKv：增删查列、字典序键、前缀列举与关闭清空', async () => {
  const kv = new MemoryKv();
  assert.equal(kv.name, 'memory');
  assert.equal(await kv.get('missing'), undefined);
  await kv.set('b', '2');
  await kv.set('a', '1');
  assert.equal(await kv.get('a'), '1');
  assert.deepEqual(await kv.keys(), ['a', 'b']);
  assert.deepEqual(await kv.list('a'), [{ key: 'a', value: '1' }]);
  assert.deepEqual(await kv.list(), [
    { key: 'a', value: '1' },
    { key: 'b', value: '2' },
  ]);
  assert.equal(await kv.has('a'), true);
  assert.equal(await kv.delete('a'), true);
  assert.equal(await kv.delete('a'), false);
  await kv.close();
  assert.deepEqual(await kv.keys(), []);
});

test('JsonFileKv：文件缺失视为空表，写入原子落盘并可跨实例读回', async () => {
  const dir = makeTempDir();
  const path = join(dir, 'nested', 'kv.json');
  const kv = new JsonFileKv(path);
  assert.equal(kv.name, 'json-file');
  assert.equal(await kv.get('missing'), undefined);
  assert.deepEqual(await kv.keys(), []);

  await kv.set('__proto__', 'plain-key');
  await kv.set('b', '2');
  await kv.set('a', '1');
  assert.equal(await kv.has('toString'), false, '继承属性不算存在');
  assert.equal(await kv.get('__proto__'), 'plain-key');
  assert.deepEqual(await kv.keys(), ['__proto__', 'a', 'b']);
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>;
  assert.equal(raw['a'], '1');

  const reopened = new JsonFileKv(path);
  assert.equal(await reopened.get('a'), '1');
  assert.equal(await reopened.delete('a'), true);
  assert.equal(await reopened.delete('a'), false);

  // close 只丢内存缓存：后续访问重新读盘（磁盘上仍有 b）。
  await reopened.close();
  assert.equal(await reopened.get('b'), '2');
});

test('SqliteKv：upsert、字典序键、前缀列举与删除', async () => {
  const dir = makeTempDir();
  const kv = new SqliteKv(join(dir, 'kv.db'));
  assert.equal(kv.name, 'sqlite');
  await kv.set('b', '2');
  await kv.set('a', '1');
  await kv.set('a', 'updated');
  assert.equal(await kv.get('a'), 'updated');
  assert.deepEqual(await kv.keys(), ['a', 'b']);
  assert.deepEqual(await kv.list('a'), [{ key: 'a', value: 'updated' }]);
  assert.equal(await kv.has('b'), true);
  assert.equal(await kv.delete('b'), true);
  assert.equal(await kv.get('b'), undefined);
  // Windows 下 SQLite 仍持有文件句柄：先关连接，临时目录才能被清理。
  await kv.close();
});
