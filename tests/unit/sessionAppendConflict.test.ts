import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { SqliteStorage } from '../../src/kernel/adapters/storage/sqliteStorage.ts';
import { EventPersister } from '../../src/kernel/core/loop/eventPersister.ts';

const event = (id: string): SessionEvent => ({
  id, type: 'user', sessionId: 'session', timestamp: '2026-11-25T00:00:00.000Z', payload: id,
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
