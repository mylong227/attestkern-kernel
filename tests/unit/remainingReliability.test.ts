import { AsyncFileLock } from '../../src/kernel/util/concurrency/asyncFileLock.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { DurableJsonlAppender } from '../../src/kernel/util/api/jsonl.ts';
import { FileLock } from '../../src/kernel/util/concurrency/fileLock.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { CostBudget } from '../../src/kernel/adapters/model/costBudget.ts';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { CheckpointRollbackJournal } from '../../src/kernel/adapters/storage/checkpointRollbackJournal.ts';
import { SessionRetrievalIndex } from '../../src/kernel/core/sessionRetrievalIndex.ts';
import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { WorkspaceSnapshotPort } from '../../src/contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import type { FileSnapshot } from '../../src/contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';

const event = (id: string, seq: number): SessionEvent => ({
  id, seq, type: 'user', sessionId: 'session', timestamp: '2026-11-25T00:00:00Z', payload: { text: id },
});

test('异步文件锁失去所有权时停止续租，释放幂等，超时不进入写操作', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-lock-renew-'));
  const path = join(directory, 'owned');
  const lock = new AsyncFileLock(path, { leaseMs: 300 });
  const renew = vi.spyOn(FileLock.prototype, 'renew').mockReturnValueOnce(true).mockReturnValueOnce(false);
  vi.useFakeTimers();
  try {
    assert.equal(await lock.acquire(), true);
    vi.advanceTimersByTime(500);
    assert.equal(renew.mock.calls.length, 2);
    lock.release();
    lock.release();
    const acquire = vi.spyOn(AsyncFileLock.prototype, 'acquire').mockResolvedValueOnce(false);
    try {
      await assert.rejects(AsyncFileLock.run(path, async () => assert.fail('不应运行')), /独占锁超时/);
    } finally {
      acquire.mockRestore();
    }
  } finally {
    lock.release();
    renew.mockRestore();
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  }
});

test('会话索引忽略无正文消息，不给缺少调用 ID 的工具结果附加来源', () => {
  const noBody = event('empty', 1);
  const docs = SessionRetrievalIndex.documentsOf([
    noBody, { ...event('result', 2), type: 'tool_result', payload: { output: 'ok' } },
  ]);
  assert.equal(docs.length, 1);
  assert.ok(docs[0]?.text.endsWith('ok'));
  assert.ok(!docs[0]?.text.includes('[tool:'));
  const remove = vi.fn(() => 0);
  new SessionRetrievalIndex('session', { name: 'index', index: () => undefined, search: () => [], remove })
    .rewind([noBody], []);
  assert.equal(remove.mock.calls.length, 0);
});

test('JSONL 重试已保存的批次不重复追加，修复前重新确认文件状态', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'session-append-'));
  try {
    const storage = new JsonlStorage(directory);
    const events = [event('saved', 1)];
    await storage.save('session', events);
    const file = join(directory, 'session.jsonl');
    const original = await readFile(file, 'utf8');
    await storage.append('session', events, 0);
    assert.equal(await readFile(file, 'utf8'), original);
    const acquire = vi.spyOn(AsyncFileLock.prototype, 'acquire');
    try {
      await writeFile(file, original.trimEnd());
      acquire.mockImplementationOnce(async () => {
        await writeFile(file, original);
        return true;
      });
      assert.equal((await storage.load('session'))[0]?.id, 'saved');
      assert.equal(await readFile(file, 'utf8'), original);

      await writeFile(file, '{"id":');
      acquire.mockImplementationOnce(async () => {
        await rm(file);
        return true;
      });
      await assert.rejects(storage.load('session'), /自愈后不可读取/);
    } finally {
      acquire.mockRestore();
    }

    const report = new DurableJsonlAppender(file).repairSync();
    await writeFile(file, '{"id":');
    const repair = vi.spyOn(DurableJsonlAppender.prototype, 'repairSync').mockReturnValueOnce(report);
    try {
      await assert.rejects(storage.append('session', events, 0), /尾行被撕裂/);
      assert.equal(await readFile(file, 'utf8'), '{"id":');
    } finally {
      repair.mockRestore();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('JSONL refuses damaged events, duplicate IDs and broken sequence while reading legacy events', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-strict-read-'));
  try {
    const storage = new JsonlStorage(directory);
    assert.deepEqual(await storage.load('absent'), []);
    const file = join(directory, 'session.jsonl');
    for (const entries of [
      [event('one', 1), { ...event('two', 2), type: 'invented' }],
      [event('one', 1), event('one', 2)],
      [event('one', 1), event('two', 3)],
    ]) {
      await writeFile(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
      await assert.rejects(storage.load('session'));
    }
    const legacy = { ...event('legacy', 1), seq: undefined };
    await writeFile(file, JSON.stringify(legacy) + '\n');
    assert.equal((await storage.load('session'))[0]?.id, 'legacy');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('hard budgets reject requests without a valid output bound before execution', async () => {
  const budget = new CostBudget(1, new Map([['test', { inputPer1M: 1, outputPer1M: 1 }]]));
  let executions = 0;
  for (const maximum of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(budget.runMetered('test', 1, maximum, async () => { executions += 1; }));
  }
  assert.equal(executions, 0);
  await budget.runMetered('test', 1, 10, async () => { executions += 1; });
  assert.equal(executions, 1);
});

test('parallel instance environment snapshots do not share mutable settings', async () => {
  const first = { ...KernelEnv.current(), EXAMPLE_INSTANCE: 'first' };
  const second = { ...KernelEnv.current(), EXAMPLE_INSTANCE: 'second' };
  const results = await Promise.all([first, second].map((environment) =>
    KernelEnv.withSnapshot(Object.freeze(environment), async () => {
      await Promise.resolve();
      return KernelEnv.current()['EXAMPLE_INSTANCE'];
    }),
  ));
  assert.deepEqual(results, ['first', 'second']);
});

test('failed rollback restores clean file bytes and the previous event history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-rollback-journal-'));
  const file = join(directory, 'document.txt');
  const storage = new MemoryStorage();
  try {
    await writeFile(file, 'before');
    const original = [event('before', 1)];
    await storage.save('session', original);
    const snapshots: WorkspaceSnapshotPort = {
      name: 'test',
      capture: async (): Promise<FileSnapshot> => ({ root: directory, entries: [] }),
      restore: async (_root, snapshot): Promise<void> => {
        for (const entry of snapshot.entries) {
          if (entry.content !== null) await writeFile(join(directory, entry.relPath),
            Buffer.from(entry.content, entry.encoding ?? 'utf8'));
        }
      },
    };
    const save = storage.save.bind(storage);
    let failOnce = true;
    storage.save = async (sessionId, events): Promise<void> => {
      if (failOnce) { failOnce = false; throw new Error('disk unavailable'); }
      await save(sessionId, events);
    };
    const journal = new CheckpointRollbackJournal(join(directory, 'journal.json'), storage, snapshots, directory);
    await assert.rejects(journal.apply('session', [event('after', 1)], {
      root: directory, entries: [{ relPath: 'document.txt', content: 'after' }],
    }), /disk unavailable/);
    assert.equal(await readFile(file, 'utf8'), 'before');
    assert.deepEqual(await storage.load('session'), original);
    await journal.recover('session');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('restarted rollback preserves unknown legacy edits and replays a matching operation in either phase', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-rollback-recovery-'));
  try {
    const file = join(directory, 'document.txt');
    const journalFile = join(directory, 'journal.json');
    const beforeEvents = [event('before', 1)];
    const afterEvents = [event('after', 1)];
    const snapshots: WorkspaceSnapshotPort = {
      name: 'recovery-test',
      capture: async () => ({ root: directory, entries: [] }),
      restore: async (_root, snapshot) => {
        for (const entry of snapshot.entries) {
          if (entry.content !== null) await writeFile(join(directory, entry.relPath),
            Buffer.from(entry.content, entry.encoding ?? 'utf8'));
        }
      },
    };
    for (const phase of ['prepared', 'committed'] as const) {
      const storage = new JsonlStorage(join(directory, 'sessions'));
      await storage.save('session', afterEvents);
      await writeFile(file, 'partially-applied');
      await writeFile(journalFile, JSON.stringify({
        version: 1, phase, sessionId: 'session', beforeEvents, afterEvents,
        beforeFiles: { root: directory, entries: [{ relPath: 'document.txt', content: 'before' }] },
        afterFiles: { root: directory, entries: [{ relPath: 'document.txt', content: 'after' }] },
      }));
      const restarted = new JsonlStorage(join(directory, 'sessions'));
      const recovery = new CheckpointRollbackJournal(journalFile, restarted, snapshots, directory);
      await assert.rejects(recovery.recover('session'), { code: 'CONFLICT' });
      assert.equal(await readFile(file, 'utf8'), 'partially-applied');
      assert.equal(JSON.parse(await readFile(journalFile, 'utf8')).version, 1);
      assert.deepEqual(await restarted.load('session'), afterEvents);

      // 旧日志缺少归属，保留现场。用另一个路径创建带完整前后像与工作区身份的新事务。
      const active = join(directory, 'active.json');
      await writeFile(file, 'before');
      await restarted.save('session', beforeEvents);
      const unavailable = { ...snapshots, restore: async () => { throw new AttestError(ErrorCode.INTERNAL_ERROR, 'controlled failure'); } };
      const initial = new CheckpointRollbackJournal(active, restarted, unavailable, directory);
      await assert.rejects(initial.apply('session', afterEvents, {
        root: directory, entries: [{ relPath: 'document.txt', content: 'after' }],
      }), AggregateError);
      const state = JSON.parse(await readFile(active, 'utf8'));
      assert.equal(state.phase, 'prepared');
      if (phase === 'prepared') await writeFile(file, 'after');
      else await writeFile(active, JSON.stringify({ ...state, phase }));
      const adapter = new JsonlStorage(join(directory, 'sessions'));
      await new CheckpointRollbackJournal(active, adapter, snapshots, directory).recover('session');
      assert.equal(await readFile(file, 'utf8'), phase === 'prepared' ? 'before' : 'after');
      assert.deepEqual(await adapter.load('session'), phase === 'prepared' ? beforeEvents : afterEvents);
      await assert.rejects(readFile(active), { code: 'ENOENT' });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a deferred callback acquires a fresh file lock after its original owner releases it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-lock-context-'));
  try {
    let releaseGate = (): void => undefined;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    let deferred: Promise<string> = Promise.resolve('not-started');
    const target = join(directory, 'session');
    await AsyncFileLock.run(target, async () => {
      deferred = (async () => {
        await gate;
        return AsyncFileLock.run(target, async () => 'acquired');
      })();
    });
    releaseGate();
    assert.equal(await deferred, 'acquired');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('oversized rollback state is rejected before any file or event replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-rollback-limit-'));
  try {
    const storage = new MemoryStorage();
    const original = [{ ...event('one', 1), payload: { text: 'x'.repeat(2048) } }];
    await storage.save('session', original);
    const file = join(directory, 'journal.json');
    const journal = new CheckpointRollbackJournal(file, storage, undefined, directory, 1024);
    await assert.rejects(journal.apply('session', [], undefined), /超过读取上限/);
    assert.deepEqual(await storage.load('session'), original);
    await assert.rejects(readFile(file), { code: 'ENOENT' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
