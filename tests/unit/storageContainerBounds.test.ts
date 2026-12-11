/** 存储/容器边界（2026-11-07 审计 P2 批次）。 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { JsonFileKv } from '../../src/kernel/adapters/kv/jsonFileKv.ts';
import { MemoryKv } from '../../src/kernel/adapters/kv/memoryKv.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { SqliteStorage } from '../../src/kernel/adapters/storage/sqliteStorage.ts';
import { Zip } from '../../src/kernel/plugin/zip.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

test('JsonFileKv：__proto__ 是普通键，不污染原型；keys 字典序', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-jsonkv-'));
  try {
    const kv = new JsonFileKv(join(dir, 'kv.json'));
    await kv.set('__proto__', 'value');
    await kv.set('constructor', 'ctor');
    await kv.set('b', '2');
    await kv.set('a', '1');
    assert.equal(await kv.get('__proto__'), 'value');
    assert.equal(await kv.get('constructor'), 'ctor');
    assert.deepEqual(await kv.keys(), ['__proto__', 'a', 'b', 'constructor']);
    // 重新加载（走 JSON.parse → null 原型归一）后仍一致。
    const reopened = new JsonFileKv(join(dir, 'kv.json'));
    assert.equal(await reopened.get('__proto__'), 'value');
    assert.equal(await reopened.get('toString'), undefined, '继承属性不得被当成存在的键');
    // 写盘内容仍是普通 JSON（可被其它工具读）。
    assert.deepEqual(await reopened.list('a'), [{ key: 'a', value: '1' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MemoryKv：keys/list 与 sqlite/json-file 同为字典序', async () => {
  const kv = new MemoryKv();
  for (const key of ['c', 'a', 'b']) await kv.set(key, key);
  assert.deepEqual(await kv.keys(), ['a', 'b', 'c']);
  assert.deepEqual(
    (await kv.list()).map((entry) => entry.key),
    ['a', 'b', 'c'],
  );
});

test('JsonlStorage/SqliteStorage：listSessions 与后端无关地列出会话（重启后恢复历史）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-listsessions-'));
  try {
    const event = (sessionId: string): SessionEvent => ({
      id: 'e1',
      type: 'system',
      sessionId,
      timestamp: '2026-11-07T00:00:00.000Z',
      payload: { content: 'x' },
    });
    const jsonl = new JsonlStorage(join(dir, 'jsonl'));
    await jsonl.save('sess-b', [event('sess-b')]);
    await jsonl.save('sess-a', [event('sess-a')]);
    assert.deepEqual(await jsonl.listSessions(), ['sess-a', 'sess-b']);

    let sqlite: SqliteStorage | undefined;
    try {
      sqlite = new SqliteStorage(join(dir, 'sessions.db'));
    } catch {
      // Node 无 node:sqlite 时跳过（该后端本身会给出可行动错误）。
      sqlite = undefined;
    }
    if (sqlite !== undefined) {
      await sqlite.save('sess-b', [event('sess-b')]);
      await sqlite.save('sess-a', [event('sess-a')]);
      assert.deepEqual(await sqlite.listSessions(), ['sess-a', 'sess-b']);
      sqlite.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Zip.unzip：中央目录偏移越界给可行动错误（而不是裸 RangeError）', () => {
  const good = Zip.zipStore([{ name: 'a.txt', data: Buffer.from('x') }]);
  // 把 EOCD 里的 central directory offset 改成一个巨大值。
  const eocd = good.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0);
  const broken = Buffer.from(good);
  broken.writeUInt32LE(0xffff_fff0, eocd + 16);
  assert.throws(() => Zip.unzip(broken), /偏移越界|中央目录/u);
  // 空包仍是合法输入（0 条目）。
  assert.deepEqual(Zip.unzip(Zip.zipStore([])), []);
});
