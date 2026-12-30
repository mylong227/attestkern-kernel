import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { JsonlStorage, MemoryStorage, type StoragePort } from '../../src/index.ts';

test.each(['memory', 'jsonl'])('公开存储端口允许同一调用链在会话锁内读写，失败后可重获锁 %s', async backend => {
  const dir = await mkdtemp(join(tmpdir(), 'sdk-session-lock-'));
  const storage: StoragePort = backend === 'memory' ? new MemoryStorage() : new JsonlStorage(dir);
  const event = { sessionId: 'a', id: 'e1', type: 'user' as const, seq: 1, payload: 'hello', timestamp: '2026-12-30' };
  try {
    await assert.rejects(storage.withSessionLock!('a', async () => {
      await storage.save('a', [event]);
      await storage.withSessionLock!('a', async () => {
        assert.deepEqual(await storage.load('a'), [event]);
        throw new Error('release-after-failure');
      });
    }), /release-after-failure/u);
    assert.deepEqual(await storage.withSessionLock!('a', () => storage.load('a')), [event]);
  } finally {
    await storage.close?.();
    await rm(dir, { recursive: true, force: true });
  }
});
