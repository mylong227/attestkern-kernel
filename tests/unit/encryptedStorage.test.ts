import { CheckpointRollbackJournal } from '../../src/kernel/adapters/storage/checkpointRollbackJournal.ts';
import type { WorkspaceSnapshotPort } from '../../src/contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { EncryptedStorage } from '../../src/kernel/adapters/storage/encryptedStorage.ts';
import { AesGcmTextCodec } from '../../src/kernel/adapters/memory/aesGcmTextCodec.ts';
import { FileLongTermMemory } from '../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const event = (id: string, seq: number): SessionEvent => ({
  id, seq, sessionId: 'private', timestamp: '2026-11-25T00:00:00Z',
  type: 'user', payload: { content: 'confidential-customer-source' },
});

test('encrypted storage forwards close to the wrapped backend', () => {
  let closed = 0;
  const inner = new MemoryStorage();
  (inner as unknown as { close: () => void }).close = () => {
    closed += 1;
  };
  const codec = { encode: (text: string): string => text, decode: (text: string): string => text };
  new EncryptedStorage(inner, codec).close();
  assert.equal(closed, 1, '包装层必须转发 close（否则加密+SQLite 的句柄无法关闭）');
  assert.doesNotThrow(() => new EncryptedStorage(new MemoryStorage(), codec).close());
});

test('encrypted JSONL preserves ciphertext prefixes across append and restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-encrypted-storage-'));
  try {
    const codec = new AesGcmTextCodec({ keyFile: join(directory, 'key') });
    const events = [event('one', 1), event('two', 2), event('three', 3)];
    const summary: SessionEvent[] = [];
    const backend = Object.assign(new MemoryStorage(), {
      writeSummary: async (session: string, sealed: readonly SessionEvent[]) => {
        assert.equal(session, 'private');
        summary.push(...sealed);
      },
    });
    await new EncryptedStorage(backend, codec).writeSummary('private', events);
    assert.deepEqual(summary.map((item) => item.id), ['one', 'two', 'three']);
    assert.equal(JSON.stringify(summary).includes('confidential-customer-source'), false);
    await new EncryptedStorage(new MemoryStorage(), codec).writeSummary('private', events);
    const storage = new EncryptedStorage(new JsonlStorage(directory), codec);
    await storage.save('private', events.slice(0, 1));
    await storage.append('private', events.slice(0, 2), 1);
    const restarted = new EncryptedStorage(new JsonlStorage(directory), codec);
    assert.deepEqual(await restarted.load('private'), events.slice(0, 2));
    await restarted.append('private', events, 2);
    assert.deepEqual(await storage.load('private'), events);
    assert.equal((await readFile(join(directory, 'private.jsonl'), 'utf8')).includes('confidential-customer-source'), false);
    await assert.rejects(storage.append('private', events, 2), /前缀冲突/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('ephemeral memory creates no fact file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-ephemeral-memory-'));
  try {
    const file = join(directory, 'facts.jsonl');
    const memory = new FileLongTermMemory(file, undefined, 90, Date.now, 0.5, false, { persist: false });
    memory.remember({
      id: 'fact', text: 'private fact', importance: 3,
      createdAt: '2026-11-25T00:00:00Z', sessionId: 'private', source: 'tool',
    });
    assert.equal(memory.count, 1);
    memory.delete('fact');
    await assert.rejects(readFile(file), { code: 'ENOENT' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('explicit plaintext migration encrypts complete facts and refuses to overwrite damaged input', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-memory-migration-'));
  try {
    const file = join(directory, 'facts.jsonl');
    const original = new FileLongTermMemory(file, undefined, 90, Date.now, 0.5, false, { governance: false });
    original.remember({ id: 'legacy', text: 'secret-migration-fact', importance: 3,
      createdAt: '2026-11-25T00:00:00Z', sessionId: 'private', source: 'tool' });
    const codec = new AesGcmTextCodec({ keyFile: join(directory, 'key') });
    const migrated = new FileLongTermMemory(file, codec, 90, Date.now, 0.5, false, { migratePlaintext: true });
    assert.equal(migrated.count, 1);
    assert.equal((await readFile(file, 'utf8')).includes('secret-migration-fact'), false);
    assert.equal(new FileLongTermMemory(file, codec).count, 1);
    const damaged = JSON.stringify({ id: 'valid', text: 'retained', importance: 1 }) + '\n{broken\n';
    await writeFile(file, damaged);
    assert.throws(() => new FileLongTermMemory(file, codec, 90, Date.now, 0.5, false, { migratePlaintext: true }), /拒绝覆盖/);
    assert.equal(await readFile(file, 'utf8'), damaged);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the encryption wrapper preserves an absent backend session-lock capability', () => {
  const storage = new EncryptedStorage({
    name: 'unlocked', save: async () => undefined, load: async () => [],
  }, { encode: (value) => value, decode: (value) => value });
  assert.equal(storage.withSessionLock, undefined);
  assert.equal(storage.atomicAppend, false);
});

test('encrypted payloads bind metadata and cannot be copied into another session', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-encrypted-binding-'));
  try {
    const backend = new MemoryStorage();
    const storage = new EncryptedStorage(backend, new AesGcmTextCodec({ keyFile: join(directory, 'key') }));
    await storage.save('private', [event('one', 1)]);
    const encrypted = (await backend.load('private'))[0]!;
    for (const patch of [{ id: 'changed' }, { type: 'assistant' as const },
      { timestamp: 'later' }, { seq: 2 }, { sessionId: 'foreign' }]) {
      await backend.save('private', [{ ...encrypted, ...patch }]);
      await assert.rejects(storage.load('private'), /元数据|归属/);
    }
    await storage.save('foreign', [{ ...event('other', 1), sessionId: 'foreign' }]);
    await backend.save('private', await backend.load('foreign'));
    await assert.rejects(storage.load('private'), /归属/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rollback journals protect encrypted sessions and recover with the same codec', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-encrypted-journal-'));
  try {
    const codec = new AesGcmTextCodec({ keyFile: join(directory, 'key') });
    const storage = new EncryptedStorage(new JsonlStorage(join(directory, 'sessions')), codec);
    const original = [event('one', 1)];
    await storage.save('private', original);
    await writeFile(join(directory, 'document.txt'), 'private-file-before');
    const unavailable: WorkspaceSnapshotPort = {
      name: 'unavailable', capture: async () => ({ root: directory, entries: [] }),
      restore: async () => { throw new Error('restore unavailable'); },
    };
    const journalFile = join(directory, 'rollback.json');
    const journal = new CheckpointRollbackJournal(journalFile, storage, unavailable, directory);
    await assert.rejects(journal.apply('private', [event('two', 1)], {
      root: directory, entries: [{ relPath: 'document.txt', content: 'after' }],
    }), /恢复日志已保留/);
    const persisted = await readFile(journalFile, 'utf8');
    assert.equal(persisted.includes('confidential-customer-source'), false);
    assert.equal(persisted.includes('private-file-before'), false);
    assert.equal(JSON.parse(codec.decode(persisted)).phase, 'prepared');
    const available: WorkspaceSnapshotPort = {
      ...unavailable,
      restore: async (_root, snapshot) => {
        for (const entry of snapshot.entries) {
          if (entry.content !== null) await writeFile(join(directory, entry.relPath),
            Buffer.from(entry.content, entry.encoding ?? 'utf8'));
        }
      },
    };
    await new CheckpointRollbackJournal(journalFile, storage, available, directory).recover('private');
    assert.deepEqual(await storage.load('private'), original);
    assert.equal(await readFile(join(directory, 'document.txt'), 'utf8'), 'private-file-before');
    await assert.rejects(readFile(journalFile), { code: 'ENOENT' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
