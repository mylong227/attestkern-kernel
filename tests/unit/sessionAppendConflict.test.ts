import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SqliteStorage } from '../../src/kernel/adapters/storage/sqliteStorage.ts';
import { EventPersister } from '../../src/kernel/core/loop/eventPersister.ts';

const event = (id: string): SessionEvent => ({
  id, type: 'user', sessionId: 'session', timestamp: '2026-11-25T00:00:00.000Z', payload: id,
});

test('回滚持锁时并发落盘不互等，排队写入不能恢复已截断的事件', async () => {
  const storage = new MemoryStorage();
  const head = [event('kept')];
  let live = [...head, event('removed')];
  const persister = new EventPersister(storage, 'session', () => live);
  const locked = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  try {
    const rollback = storage.withSessionLock('session', async () => {
      locked.resolve();
      await pending.promise;
      await storage.save('session', head);
      live = head;
      await persister.rewindTo(head.length);
    });
    await locked.promise;
    const background = persister.flush();
    pending.resolve();
    await Promise.all([rollback, background]);
    assert.deepEqual(await storage.load('session'), head);
    assert.equal(persister.savedCount, head.length);
    assert.equal(persister.failureReason(), undefined);
    live = [...head, event('next')];
    await persister.flush();
    assert.deepEqual(await storage.load('session'), live);
    live = [];
    await persister.rewindTo(0);
    assert.deepEqual(await storage.load('session'), []);
    assert.equal(persister.hasUnsaved(live), false);
  } finally {
    persister.dispose();
  }
}, 3000);

test('a stale JSONL or SQLite writer does not replace a newer session history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-append-'));
  const first = event('base');
  const written = [first, event('fresh')];
  const stale = [first, event('stale')];
  const database = new SqliteStorage(join(root, 'session.sqlite'));
  try {
    for (const [reader, writer] of [
      [new JsonlStorage(root), new JsonlStorage(root)],
      [database, database],
    ] as const) {
      await writer.append('session', [first], 0);
      await writer.append('session', written, 1);
      const persister = new EventPersister(reader, 'session', () => stale, {
        batchDelayMs: 0, persistedEventCount: 1,
      });
      await persister.flush();
      assert.ok(persister.failureReason());
      assert.deepEqual(await reader.load('session'), written);
      persister.dispose();
    }
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('会话锁获取失败时记录错误，不在锁外补写', async () => {
  const storage = new MemoryStorage();
  const locked = {
    name: 'unavailable',
    load: storage.load.bind(storage),
    save: storage.save.bind(storage),
    withSessionLock: async () => Promise.reject(new Error('session unavailable')),
  };
  const persister = new EventPersister(locked, 'session', () => [event('blocked')]);
  try {
    await persister.flush();
    assert.match(persister.failureReason() ?? '', /session unavailable/u);
    assert.deepEqual(await storage.load('session'), []);
  } finally {
    persister.dispose();
  }
});
