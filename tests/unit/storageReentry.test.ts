import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoragePort } from '../../src/contracts/ports/memory/storage/storagePort.ts';
import { CheckpointRollbackJournal } from '../../src/kernel/adapters/storage/checkpointRollbackJournal.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { SqliteStorage } from '../../src/kernel/adapters/storage/sqliteStorage.ts';

test.each(['memory', 'jsonl', 'sqlite', 'sqlite-file'])('回滚、恢复及 rewind 可在同一会话锁中重入，独立竞争者排队 %s', async mode => {
  const dir = await mkdtemp(join(tmpdir(), 'session-lock-'));
  const storage: StoragePort = mode === 'memory' ? new MemoryStorage() : mode === 'jsonl'
    ? new JsonlStorage(dir) : new SqliteStorage(mode === 'sqlite' ? ':memory:' : join(dir, 'db.sqlite'));
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let rewinds = 0;
  let written = false;
  const journal = new CheckpointRollbackJournal(join(dir, 'journal.json'), storage, undefined, dir, undefined, {
    rewind: async (session, size) => {
      await storage.withSessionLock!(session, async () => assert.equal((await storage.load(session)).length, size));
      if (++rewinds > 1) return true;
      entered.resolve();
      await release.promise;
      throw new Error('recovery required');
    },
  });
  try {
    const work = assert.rejects(journal.apply('s', [], undefined), /recovery required/);
    await entered.promise;
    const queued = storage.save('s', []).then(() => { written = true; });
    try {
      let other = false;
      const independent = storage.save('independent', []).then(() => { other = true; });
      await vi.waitFor(() => assert.ok(other), { timeout: 3000 });
      await independent;
      assert.equal(written, false);
    } finally {
      release.resolve();
      await Promise.all([work, queued]);
    }
    assert.ok(written);
    await journal.recover('s');
    await journal.recover('s');
    assert.equal(rewinds, 2);
    assert.deepEqual(await storage.load('s'), []);
  } finally {
    release.resolve();
    await storage.close?.();
    await rm(dir, { recursive: true, force: true });
  }
}, 15_000);

test('拒绝无法重入的替代适配器时保留原状态并释放锁', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'session-invalid-lock-'));
  let active = false;
  let written = false;
  const broken: StoragePort = {
    name: 'non-reentrant',
    withSessionLock: async (_session, operation) => {
      if (active) throw new Error('nested lock');
      active = true;
      try { return await operation(); } finally { active = false; }
    },
    load: async session => broken.withSessionLock!(session, async () => []),
    save: async () => { written = true; },
  };
  try {
    const journal = new CheckpointRollbackJournal(join(dir, 'journal.json'), broken, undefined, dir);
    await assert.rejects(journal.apply('s', [], undefined), /nested lock/);
    assert.equal(active, false);
    assert.equal(written, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
