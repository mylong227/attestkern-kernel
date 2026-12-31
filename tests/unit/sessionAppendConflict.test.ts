import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, readFile, symlink, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { sessionStorageInstaller } from '../../src/kernel/adapters/storage/api/eventHistory.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SqliteStorage } from '../../src/kernel/adapters/storage/sqliteStorage.ts';
import { EventPersister } from '../../src/kernel/core/loop/eventPersister.ts';

const event = (id: string): SessionEvent => ({
  id, type: 'user', sessionId: 'session', timestamp: '2026-11-25T00:00:00.000Z', payload: id,
});

test('移交拒绝被链接到其他根的源目录和父附件目录，避免读取或写入工作区外内容', async () => {
  const base = await mkdtemp(join(tmpdir(), 'handoff-redirect-'));
  try {
    const child = join(base, 'child');
    const parent = new JsonlStorage(join(base, 'parent'));
    const storage = sessionStorageInstaller.forSubagent(parent, child);
    const source = join(storage.location!, 'attachments');
    const files = await sessionStorageInstaller.attachments(storage)!.spillFiles('child', [
      { name: 'image.png', mediaType: 'image/png', data: Buffer.alloc(90_000).toString('base64') },
    ]);
    const transfer = () => sessionStorageInstaller.transfer(parent, child, [{ ...event('x'), payload: { files } }]);
    const unrelated = join(base, 'outside');
    await rename(source, unrelated);
    await symlink(unrelated, source, 'junction');
    await assert.rejects(transfer(), { code: 'PATH_OUTSIDE_WORKSPACE' });
    await rm(source, { recursive: true });
    await rename(unrelated, source);
    await mkdir(unrelated);
    await mkdir(parent.location, { recursive: true });
    await symlink(unrelated, join(parent.location, 'attachments'), 'junction');
    await assert.rejects(transfer(), { code: 'PATH_OUTSIDE_WORKSPACE' });
    await assert.rejects(readFile(join(unrelated, files[0]!.path!.split('/')[1]!)), { code: 'ENOENT' });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('交接后清理子工作树不丢附件，内容不符和目录越界均拒绝移交', async () => {
  const base = await mkdtemp(join(tmpdir(), 'handoff-attachment-'));
  const child = join(base, 'child');
  const parent = new JsonlStorage(join(base, 'parent'));
  const storage = sessionStorageInstaller.forSubagent(parent, child);
  try {
    const bytes = Buffer.alloc(300 * 1024, 35);
    const files = await sessionStorageInstaller.attachments(storage)!.spillFiles('child', [
      { name: 'document.pdf', mediaType: 'application/pdf', data: bytes.toString('base64') },
    ]);
    const path = files[0]!.path!;
    const events = [{ ...event('attachment'), payload: { files: [...files, ...files] } }, event('text')];
    const transfer = () => sessionStorageInstaller.transfer(parent, child, events);
    await transfer();
    await assert.rejects(sessionStorageInstaller.transfer(parent, child, [
      { ...event('invalid'), payload: { files: [{ ...files[0], path: '../secret' }] } },
    ]), { code: 'STORAGE_CORRUPT' });
    await writeFile(join(storage.location!, path), 'changed');
    await assert.rejects(transfer(), { code: 'STORAGE_CORRUPT' });
    await rm(child, { recursive: true });
    assert.deepEqual(await readFile(join(parent.location, path)), bytes);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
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

test('追加时校验新增事件与历史衔接，拒绝后仍能读取原历史并继续追加', async () => {
  const root = await mkdtemp(join(tmpdir(), 'append-validate-'));
  const db = new SqliteStorage(join(root, 'events.sqlite'));
  const first = { ...event('a'), seq: 0 };
  const next = { ...event('b'), seq: 1 };
  try {
    for (const store of [new JsonlStorage(root), db, new MemoryStorage()]) {
      await store.append('session', [first], 0);
      for (const tail of [
        [{ ...next, seq: 2 }], [{ ...next, id: first.id }], [next, { ...next, seq: 2 }],
        [next, { ...event('c'), seq: 3 }], [{ ...next, seq: Number.MAX_SAFE_INTEGER + 1 }],
        [{ ...next, type: 'turn_verification' as const }], [{ ...next, payload: undefined }],
      ]) {
        await assert.rejects(store.append('session', [first, ...tail], 1), { code: 'INVALID_ARGUMENT' });
        assert.deepEqual(await store.load('session'), [first]);
      }
      if (!(store instanceof MemoryStorage)) {
        const circular: Record<string, object> = {};
        circular['self'] = circular;
        await assert.rejects(store.append('session', [first, { ...next, payload: circular }], 1), { code: 'INVALID_ARGUMENT' });
        assert.deepEqual(await store.load('session'), [first]);
      }
      await store.append('session', [first, next], 1);
      assert.deepEqual(await store.load('session'), [first, next]);
    }
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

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
      const forked = [{ ...first, payload: 'overwritten' }, written[1]!, event('next')];
      for (const store of [writer, reader]) {
        await assert.rejects(store.append('session', forked, 2));
        assert.deepEqual(await store.load('session'), written);
      }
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
