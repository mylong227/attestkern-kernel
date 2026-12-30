import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttestError, AttestKernel, ErrorCode, JsonlStorage, MemoryStorage, type StoragePort } from '../../src/index.ts';
import { FileSessionLease } from '../../src/embed.ts';
// 旧宿主租约互斥用例必须走原公开入口。
import { AsyncFileLock } from '../../src/kernel/util/concurrency/asyncFileLock.ts';
import { CheckpointManager } from '../../src/maintenance.ts';
import { EventFactory } from '../../src/kernel/composition/eventFactory.ts';
import { PendingRequestFactory } from '../../src/kernel/core/pendingRequestFactory.ts';
import { sharedRewindRegistryFactory } from '../../src/kernel/core/liveSessionRewindRegistryFactory.ts';
import { SqliteStorage } from '../../src/kernel/adapters/storage/sqliteStorage.ts';
import { EncryptedStorage } from '../../src/kernel/adapters/storage/encryptedStorage.ts';
import { AesGcmTextCodec } from '../../src/kernel/adapters/memory/aesGcmTextCodec.ts';
import { FileLongTermMemory } from '../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import { SessionArchiveLayout } from '../../src/kernel/adapters/storage/sessionArchiveLayout.ts';

const sessionArchives = new SessionArchiveLayout();
import { ExecutionCertificates } from '../../src/kernel/receipts/executionCertificate/executionCertificates.ts';

let workspaceRoot: string;
const factory = new EventFactory();
const model = { name: 'local', generate: async () => ({ text: 'done' }) };
beforeEach(() => { workspaceRoot = mkdtempSync(join(tmpdir(), 'session-integrity-')); });
afterEach(() => { rmSync(workspaceRoot, { recursive: true, force: true, maxRetries: 5 }); });

it.each(['jsonl', 'sqlite'])('%s 存储与旧宿主互斥，过期的释放操作不能解除新租约', async (kind) => {
  const id = 'orders';
  const location = join(workspaceRoot, kind);
  const storage = kind === 'sqlite' ? new SqliteStorage(location) : new JsonlStorage(location);
  const target = kind === 'sqlite'
    ? location + '.' + createHash('sha256').update(id).digest('hex')
    : sessionArchives.mainFileOf(location, id);
  try {
    const legacyRelease = await AsyncFileLock.reserveCreation(target);
    try {
      expect(existsSync(target + '.create.lock')).toBe(true);
      await expect(storage.reserveCreation!(id)).rejects.toMatchObject({ code: ErrorCode.SESSION_BUSY });
    } finally {
      legacyRelease();
    }
    const release = await storage.reserveCreation!(id);
    try {
      legacyRelease();
      await expect(AsyncFileLock.reserveCreation(target)).rejects.toMatchObject({ code: ErrorCode.SESSION_BUSY });
      const releaseOther = await storage.reserveCreation!('other');
      releaseOther();
    } finally {
      release();
    }
    expect(existsSync(target + '.create.lock')).toBe(false);
  } finally {
    if (storage instanceof SqliteStorage) storage.close();
  }
});

it('宿主文件租约被接管后只通知原持有者一次，旧句柄不能解锁新持有者', async () => {
  const targetOf = (id: string): string => join(workspaceRoot, id);
  const lease = new FileSessionLease(targetOf);
  const successor = new FileSessionLease(targetOf);
  const lost = vi.fn();
  const otherLost = vi.fn();
  let release: (() => void) | undefined;
  let releaseNext: (() => void) | undefined;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    release = await lease.reserveCreation('orders', lost);
    await expect(successor.reserveCreation('orders')).rejects.toMatchObject({ code: ErrorCode.SESSION_BUSY });
    renameSync(targetOf('orders') + '.create.lock', join(workspaceRoot, 'displaced'));
    releaseNext = await successor.reserveCreation('orders', otherLost);
    vi.advanceTimersToNextTimer();
    vi.advanceTimersToNextTimer();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(otherLost).not.toHaveBeenCalled();
    release();
    await expect(lease.reserveCreation('orders')).rejects.toMatchObject({ code: ErrorCode.SESSION_BUSY });
  } finally {
    releaseNext?.();
    release?.();
    vi.useRealTimers();
  }
});

it('相同 ID 的事件和回卷仅在同一存储实例内共享，注销不会误删另一实例', async () => {
  const a = new MemoryStorage();
  const b = new MemoryStorage();
  const left = new CheckpointManager(a, { workspaceRoot });
  const tool = new CheckpointManager(a, { workspaceRoot });
  const right = new CheckpointManager(b, { workspaceRoot });
  const event = factory.user('id', 'left');
  left.registerLiveEvents('id', () => [event]);
  right.registerLiveEvents('id', () => [factory.user('id', 'right')]);
  expect(() => tool.registerLiveEvents('id', () => [])).toThrow();
  tool.unregisterLiveEvents('id');
  await tool.snapshot('id', 'one');
  expect(await a.load('checkpoint:id:one')).toEqual([event]);
  const rewind = vi.fn(async () => {});
  sharedRewindRegistryFactory.forScope(b).register('id', rewind);
  await tool.rollback('id', 'one');
  expect(rewind).not.toHaveBeenCalled();
  left.unregisterLiveEvents('id');
  expect((await right.snapshot('id', 'two')).eventCount).toBe(1);
  right.unregisterLiveEvents('id');
});

it.each(['jsonl', 'sqlite'])('加密 %s 检查点可列出和回滚，密文不可跨标签移植', async (kind) => {
  const inner = kind === 'sqlite' ? new SqliteStorage(join(workspaceRoot, 'data.sqlite'))
    : new JsonlStorage(join(workspaceRoot, 'events'));
  try {
    const codec = new AesGcmTextCodec({ keyFile: join(workspaceRoot, 'key'), envVar: 'TEST_CHECKPOINT_KEY' });
    const storage = new EncryptedStorage(inner, codec);
    const checkpoints = new CheckpointManager(storage, { workspaceRoot });
    const first = factory.user('id', 'first');
    await storage.save('id', [first]);
    await checkpoints.snapshot('id', 'first');
    expect(await checkpoints.list('id')).toMatchObject([{ label: 'first' }]);
    await storage.save('id', [first, factory.assistant('id', 'second')]);
    await checkpoints.rollback('id', 'first');
    expect(await storage.load('id')).toEqual([first]);
    await expect(storage.save('checkpoint:other:first', [first])).rejects.toThrow();
    const sealed = await inner.load('checkpoint:id:first');
    await inner.save('checkpoint:id:copy', sealed.map((row) => ({ ...row, sessionId: 'checkpoint:id:copy' })));
    await expect(storage.load('checkpoint:id:copy')).rejects.toThrow();
  } finally {
    if (inner instanceof SqliteStorage) inner.close();
  }
});

it.each(['jsonl', 'sqlite'])('普通 %s 交换等长检查点后，拒绝错误标签并保留当前历史', async (kind) => {
  const store = kind === 'sqlite' ? new SqliteStorage(join(workspaceRoot, 'data.sqlite')) : new JsonlStorage(join(workspaceRoot, 'events'));
  const manager = new CheckpointManager(store, { workspaceRoot });
  try {
    for (const label of ['one', 'two']) {
      await store.save('id', [factory.user('id', label)]);
      await manager.snapshot('id', label);
    }
    const before = await store.load('id');
    await store.save('checkpoint:id:one', await store.load('checkpoint:id:two'));
    await expect(manager.rollback('id', 'one')).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' });
    expect(await store.load('id')).toEqual(before);
  } finally { if (store instanceof SqliteStorage) store.close(); }
});

it('旧版纯事件索引仍可读取，跨会话替换拒绝回滚', async () => {
  const storage = new MemoryStorage();
  const manager = new CheckpointManager(storage, { workspaceRoot });
  const old = factory.user('id', 'one');
  await storage.save('id', [old]);
  const { label, ts, eventCount, hasFileSnapshot } = await manager.snapshot('id', 'legacy');
  const index = await storage.load('checkpoint_index:id');
  await storage.save('checkpoint_index:id', index.map((row) => ({ ...row, payload: { label, ts, eventCount, hasFileSnapshot } })));
  await storage.save('id', [old, factory.user('id', 'two')]);
  await manager.rollback('id', label);
  expect(await storage.load('id')).toEqual([old]);
  await storage.save('checkpoint:id:legacy', [factory.user('other', 'one')]);
  await expect(manager.rollback('id', label)).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' });
  expect(await storage.load('id')).toEqual([old]);
});

it('旧版事件迁移拒绝重复索引、失效租约和错误确认，成功时保留其他标签', async () => {
  const base = new MemoryStorage();
  const first = factory.user('id', 'first');
  const payload = { label: 'old', ts: first.timestamp, eventCount: 1, hasFileSnapshot: false };
  const row = { id: 'idx', sessionId: 'id', timestamp: payload.ts, type: 'system' as const, payload };
  const other = { ...row, id: 'other', payload: { ...payload, label: 'other' } };
  let expire: (() => void) | undefined;
  let loseOnRead = false;
  const store: StoragePort = {
    name: 'leased', save: base.save.bind(base),
    reserveCreation: async (_id, lost) => { expire = lost; return () => { expire = undefined; }; },
    load: async (key) => {
      if (loseOnRead && key === 'checkpoint:id:old') expire?.();
      return base.load(key);
    },
  };
  const manager = new CheckpointManager(store, { workspaceRoot });
  await base.save('checkpoint:id:old', [first]);
  await base.save('checkpoint_index:id', [row, row]);
  await expect(manager.migrateLegacy('id', 'ROLLBACK-RECOVERY')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  await expect(manager.migrateLegacy('id', 'old')).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' });
  await base.save('checkpoint_index:id', [row, other]);
  const reading = manager.migrateLegacy('id', 'old');
  await expect(new CheckpointManager(store, { workspaceRoot }).migrateLegacy('id', 'old')).rejects.toMatchObject({ code: 'SESSION_BUSY' });
  const preview = await reading;
  expect(preview.fileDigest).toBeUndefined();
  await expect(manager.migrateLegacy('id', 'old', { ...preview, eventDigest: 'invalid' })).rejects.toMatchObject({ code: 'CONFLICT' });
  loseOnRead = true;
  await expect(manager.migrateLegacy('id', 'old', preview)).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(expire).toBeUndefined();
  expect(await base.load('checkpoint_index:id')).toEqual([row, other]);
  loseOnRead = false;
  await manager.migrateLegacy('id', 'old', preview);
  expect((await base.load('checkpoint_index:id')).map((item) => item.payload)).toEqual([preview, other.payload]);
});

it.each(['jsonl', 'sqlite'])('旧版 %s 检查点先预览，确认前后重验归属与摘要，迁移后可重开', async (kind) => {
  const store = kind === 'sqlite' ? new SqliteStorage(join(workspaceRoot, 'legacy.db')) : new JsonlStorage(join(workspaceRoot, 'sessions'));
  const stateDir = join(workspaceRoot, '.attestkern-checkpoints');
  const path = join(stateDir, 'id', 'old.files.json');
  const snapshotter = { name: 'legacy', capture: async (root: string) => ({ root, entries: [] }), restore: vi.fn(async () => {}) };
  const create = () => new CheckpointManager(store, { workspaceRoot, snapshotter });
  try {
    const first = factory.user('id', 'original');
    const current = [first, factory.user('id', 'latest')];
    await store.save('id', [first]);
    const legacy = new CheckpointManager(store, { stateDir, workspaceRoot, snapshotter });
    const { label, ts, eventCount, hasFileSnapshot } = await legacy.snapshot('id', 'old');
    const index = (await store.load('checkpoint_index:id')).map((item) => ({ ...item, payload: { label, ts, eventCount, hasFileSnapshot } }));
    await store.save('checkpoint_index:id', index);
    await store.save('id', current);
    const manager = create();
    const bytes = readFileSync(path);
    const preview = await manager.migrateLegacy('id', label);
    expect(preview.fileDigest).toMatch(/^v1:/u);
    await expect(new CheckpointManager(store, { stateDir }).migrateLegacy('id', label)).rejects.toMatchObject({ code: 'CONFLICT' });
    const journal = join(stateDir, 'id', 'rollback-recovery.files.json');
    writeFileSync(journal, bytes);
    await expect(manager.migrateLegacy('id', label, preview)).rejects.toMatchObject({ code: 'CONFLICT' });
    rmSync(journal);
    expect(await store.load('checkpoint_index:id')).toEqual(index);
    manager.registerLiveEvents('id', () => current);
    await expect(manager.migrateLegacy('id', label, preview)).rejects.toMatchObject({ code: 'CONFLICT' });
    manager.unregisterLiveEvents('id');
    await expect(manager.rollback('id', label)).rejects.toMatchObject({ code: 'CONFLICT' });
    writeFileSync(path, JSON.stringify({ root: workspaceRoot, entries: [{ relPath: 'a', content: 'changed' }] }));
    await expect(manager.migrateLegacy('id', label, preview)).rejects.toMatchObject({ code: 'CONFLICT' });
    writeFileSync(path, JSON.stringify({ root: join(workspaceRoot, 'elsewhere'), entries: [] }));
    await expect(manager.migrateLegacy('id', label)).rejects.toMatchObject({ code: 'CONFLICT' });
    writeFileSync(path, bytes);
    await store.save('checkpoint:id:old', [factory.user('id', 'different')]);
    await expect(manager.migrateLegacy('id', label, preview)).rejects.toMatchObject({ code: 'CONFLICT' });
    await store.save('checkpoint:id:old', [first]);
    expect(await manager.migrateLegacy('id', label, preview)).toEqual(preview);
    await expect(manager.migrateLegacy('id', label, preview)).rejects.toMatchObject({ code: 'CONFLICT' });
    // 模拟已复制文件但索引提交中断，仅当目标与预览一致时才能继续。
    await store.save('checkpoint_index:id', index);
    const [scope] = readdirSync(stateDir).filter((name) => name !== 'id');
    const copied = join(stateDir, scope!, 'id', 'old.files.json');
    const conflict = JSON.stringify({ root: workspaceRoot, entries: [{ relPath: 'a', content: 'another' }] });
    writeFileSync(copied, conflict);
    await expect(create().migrateLegacy('id', label, preview)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(readFileSync(copied, 'utf8')).toEqual(conflict);
    writeFileSync(copied, bytes);
    expect(await create().migrateLegacy('id', label, preview)).toEqual(preview);
    expect(readFileSync(path)).toEqual(bytes);
    expect(await store.load('id')).toEqual(current);
    expect(snapshotter.restore).not.toHaveBeenCalled();
    await create().rollback('id', label);
    expect(await store.load('id')).toEqual([first]);
    expect(snapshotter.restore).toHaveBeenCalledTimes(1);
  } finally { if (store instanceof SqliteStorage) store.close(); }
});

it('共享工作区的独立存储按归属恢复文件，重开后仍能定位', async () => {
  let marker = 'first';
  const snapshotter = {
    name: 'marker', capture: async (root: string) => ({ root, entries: [], marker }),
    restore: async (_root: string, snapshot: object) => { if ('marker' in snapshot) marker = String(snapshot.marker); },
  };
  const open = (dir: string) => new CheckpointManager(new JsonlStorage(join(workspaceRoot, dir)), { workspaceRoot, snapshotter });
  for (const dir of ['first', 'second']) {
    marker = dir;
    await open(dir).snapshot('same', 'v1');
  }
  await open('first').rollback('same', 'v1');
  expect(marker).toBe('first');
  await open('second').rollback('same', 'v1');
  expect(marker).toBe('second');
  const root = join(workspaceRoot, '.attestkern-checkpoints');
  for (const dir of readdirSync(root)) {
    const file = join(root, dir, 'same', 'v1.files.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/first|second/gu, 'wrong'));
  }
  await expect(open('first').rollback('same', 'v1')).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' });
  expect(marker).toBe('second');
});

it('坏行可诊断，拒绝部分覆盖；修复后跨实例刷新墓碑和删除', () => {
  const path = join(workspaceRoot, 'facts.jsonl');
  const fact = (id: string) => ({ id, sessionId: 'id', text: 'memory ' + id, importance: 3,
    source: 'tool' as const, createdAt: new Date().toISOString() });
  const later = JSON.stringify(fact('later'));
  const bytes = [JSON.stringify(fact('one')), later, ''].join('\n');
  writeFileSync(path, bytes);
  let failed = true;
  const reader = new FileLongTermMemory(path, {
    encode: (text) => text,
    decode: (text) => {
      if (failed && text === later) throw new Error('unreadable row');
      return text;
    },
  });
  expect(reader.count).toBe(1);
  expect(reader.loadedCompletely).toBe(false);
  expect(() => reader.update('one', { importance: 4 })).toThrow();
  expect(() => reader.delete('one')).toThrow();
  expect(() => reader.remember(fact('new'))).toThrow();
  expect(readFileSync(path, 'utf8')).toBe(bytes);
  failed = false;
  expect(reader.count).toBe(2);
  expect(reader.loadedCompletely).toBe(true);
  expect(readFileSync(path, 'utf8')).toBe(bytes);
  expect(reader.update('one', { importance: 4 })).toBe(true);
  expect(reader.loadedCompletely).toBe(true);
  expect(reader.recall('memory', 3)).toHaveLength(2);
  const writer = new FileLongTermMemory(path);
  expect(writer.tombstone('one')).toBe(true);
  expect(reader.get('one')?.tombstonedAt).toBeTruthy();
  expect(reader.recall('memory', 3).map((row) => row.id)).toEqual(['later']);
  expect(writer.delete('later')).toBe(true);
  expect(reader.count).toBe(1);
  expect(new FileLongTermMemory(path).recall('memory', 3)).toEqual([]);
  expect(readFileSync(path, 'utf8')).toContain('memory one');
});

it('重放两次不增发动作回执，也不重新落盘', async () => {
  const observed = vi.fn();
  const input = { workspaceRoot, workbench: false as const, receipts: { persist: true },
    config: { events: { name: 'view', emit: observed } } };
  const open = () => AttestKernel.create({ ...input, storage: new JsonlStorage(join(workspaceRoot, 'events')) });
  const first = await open();
  const sid = 'replay';
  try {
    await first.runTask('local mock', undefined, undefined, sid);
    await first.receipts!.flush();
    expect(first.receipts!.chain.length()).toBeGreaterThan(0);
  } finally { await first.close(); }

  const kernel = await open();
  try {
    const receipts = kernel.receipts!;
    const before = receipts.chain.summary();
    const count = receipts.chain.length();
    const bytes = readFileSync(receipts.receiptsPath!);
    observed.mockClear();
    const history = await kernel.agent.replay(sid);
    await kernel.agent.replay(sid);
    await receipts.flush();
    expect(history.length).toBeGreaterThan(0);
    expect(observed).toHaveBeenCalledTimes(2 * history.length);
    expect(receipts.chain.summary()).toEqual(before);
    expect(readFileSync(receipts.receiptsPath!)).toEqual(bytes);
    expect(await kernel.agent.eventsOf(sid)).toHaveLength(history.length);
    await kernel.runTask('local mock');
    await receipts.flush();
    expect(receipts.chain.length()).toBeGreaterThan(count);
  } finally { await kernel.close(); }
});

it('大小写不同的会话不能读到原会话或它的归档', async () => {
  const store = new JsonlStorage(workspaceRoot);
  const row = factory.user('Ticket', 'private');
  await store.save('Ticket', [row]);
  for (const archived of [false, true]) {
    if (archived) sessionArchives.archive(workspaceRoot, 'Ticket');
    const dir = archived ? SessionArchiveLayout.archiveDirOf(workspaceRoot) : workspaceRoot;
    if (existsSync(join(dir, 'ticket.jsonl'))) await expect(store.load('ticket')).rejects.toMatchObject({ code: 'CONFLICT' });
    else expect(await store.load('ticket')).toEqual([]);
    expect(await store.load('Ticket')).toEqual([row]);
  }
});

it('两个内核同时恢复同一个审批时，仅持有者能消费挂起项', async () => {
  const pending = PendingRequestFactory.approval({ requestId: 'call', toolName: 'probe', target: 'local', args: {} });
  const storage = new JsonlStorage(workspaceRoot);
  await storage.save('id', [factory.toolCall('id', 'call', 'probe', {}),
    factory.turnInterrupted('id', [pending], 'approval-suspended')]);
  const hit = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const generate = vi.fn(async () => { hit.resolve(); await release.promise; return { text: 'done' }; });
  const open = () => AttestKernel.create({ workspaceRoot, workbench: false,
    storage: new JsonlStorage(workspaceRoot), model: { ...model, generate } });
  const left = await open();
  const right = await open();
  const run = (kernel: typeof left) => kernel.resumeSuspended('id', [
    { requestId: 'call', action: 'deny', resumeToken: pending.resumeToken },
  ]);
  const task = run(left);
  try {
    await Promise.race([hit.promise, task]);
    await expect(run(right)).rejects.toMatchObject({ code: 'SESSION_BUSY' });
    release.resolve();
    expect((await task).persisted).toBe(true);
    await expect(run(right)).rejects.toMatchObject({ code: 'RESUME_INVALID' });
    expect(generate).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve();
    await Promise.allSettled([task]);
    await Promise.all([left.close(), right.close()]);
  }
});

it('自定义存储适配器在读历史之前占用，跨实例竞争、丢失租约和异常均能正确释放', async () => {
  const base = new MemoryStorage();
  const leases = new Set<string>();
  let expire: (() => void) | undefined;
  const storage = (): StoragePort => ({
    name: 'shared', save: base.save.bind(base), load: base.load.bind(base),
    reserveCreation: async (id, lost) => {
      if (leases.has(id)) throw new AttestError(ErrorCode.SESSION_BUSY, 'busy');
      leases.add(id);
      expire = lost;
      return () => { leases.delete(id); };
    },
  });
  const a = storage();
  const b = storage();
  const hit = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const generate = vi.fn(model.generate);
  const open = (store: StoragePort) => AttestKernel.create({ workspaceRoot, storage: store, workbench: false, model: { ...model, generate } });
  const left = await open(a);
  const right = await open(b);
  const read = vi.spyOn(b, 'load');
  vi.spyOn(a, 'load').mockImplementationOnce(async (id) => {
    expect(leases.has(id)).toBe(true);
    hit.resolve();
    await release.promise;
    return base.load(id);
  });
  const task = left.runTask('first', undefined, undefined, 'id');
  try {
    await Promise.race([hit.promise, task]);
    await expect(right.resume('id', 'next')).rejects.toMatchObject({ code: 'SESSION_BUSY' });
    expect(read).not.toHaveBeenCalled();
    expire?.();
    release.resolve();
    await expect(task).rejects.toThrow();
    expect(generate).not.toHaveBeenCalled();
    expect(leases.size).toBe(0);
    read.mockRejectedValueOnce(new Error('read failed'));
    await expect(right.runTask('fail', undefined, undefined, 'id')).rejects.toThrow('read failed');
    expect(leases.size).toBe(0);
    expect((await right.runTask('retry', undefined, undefined, 'id')).persisted).toBe(true);
    expect(leases.size).toBe(0);
  } finally {
    release.resolve();
    await Promise.allSettled([task]);
    await Promise.all([left.close(), right.close()]);
  }
});

it('恢复在读取前占位，关停后不会再执行模型', async () => {
  const storage = new MemoryStorage();
  const pending = PendingRequestFactory.approval({ requestId: 'call', toolName: 'probe', target: 'local', args: {} });
  await storage.save('id', [factory.toolCall('id', 'call', 'probe', {}),
    factory.turnInterrupted('id', [pending], 'approval-suspended')]);
  const hit = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const generate = vi.fn(model.generate);
  const kernel = await AttestKernel.create({ workspaceRoot, workbench: false, storage, model: { ...model, generate } });
  const load = storage.load.bind(storage);
  vi.spyOn(storage, 'load').mockImplementationOnce(async (id) => {
    hit.resolve();
    await release.promise;
    return load(id);
  });
  const task = kernel.resumeSuspended('id', [{ requestId: 'call', action: 'deny', resumeToken: pending.resumeToken }]);
  await hit.promise;
  expect(kernel.agent.reservedSessionIds()).toContain('id');
  await kernel.close({ drainTimeoutMs: 0 });
  release.resolve();
  await expect(task).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
  expect(kernel.agent.reservedSessionIds()).toHaveLength(0);
});

it('新建拒绝重复 ID；存取快照隔离，过期追加无法改写历史', async () => {
  const storage = new MemoryStorage();
  const generate = vi.fn(model.generate);
  const kernel = await AttestKernel.create({ workspaceRoot, workbench: false, storage, model: { ...model, generate } });
  try {
    await kernel.runTask('one', undefined, undefined, 'same');
    const history = await storage.load('same');
    await expect(kernel.runTask('two', undefined, undefined, 'same')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(generate).toHaveBeenCalledTimes(1);
    const stale = [...history.slice(0, -1), factory.user('same', 'stale')];
    await expect(storage.append('same', stale, history.length)).rejects.toThrow();
    const snapshot = await storage.load('same');
    Object.assign(snapshot[0]!, { id: 'modified' });
    expect(await storage.load('same')).toEqual(history);
    expect((await kernel.resume('same', 'next')).persisted).toBe(true);
  } finally { await kernel.close(); }
});

it.each(['jsonl', 'sqlite', 'encrypted'])('两个 %s 实例同时新建同一 ID 时，只有一方调用模型', async (type) => {
  const open = () => {
    if (type === 'sqlite') return new SqliteStorage(join(workspaceRoot, 'shared.sqlite'));
    const store = new JsonlStorage(join(workspaceRoot, 'shared'));
    return type !== 'encrypted' ? store : new EncryptedStorage(store, new AesGcmTextCodec({
      keyFile: join(workspaceRoot, 'shared.key'), envVar: 'TEST_CHECKPOINT_KEY',
    }));
  };
  const hit = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const generate = vi.fn(async () => { hit.resolve(); await release.promise; return { text: 'done' }; });
  const stores = [open(), open()] as const;
  const create = (storage: typeof stores[number]) => AttestKernel.create({ workspaceRoot, workbench: false, storage, model: { ...model, generate } });
  const left = await create(stores[0]);
  const right = await create(stores[1]);
  const task = left.runTask('one', undefined, undefined, 'shared');
  try {
    await Promise.race([hit.promise, task]);
    await expect(right.runTask('two', undefined, undefined, 'shared')).rejects.toMatchObject({ code: 'SESSION_BUSY' });
    await expect(right.resume('shared', 'two')).rejects.toMatchObject({ code: 'SESSION_BUSY' });
    await expect(right.resumeSuspended('shared', [])).rejects.toMatchObject({ code: 'SESSION_BUSY' });
    release.resolve();
    expect((await task).persisted).toBe(true);
    await expect(right.runTask('again', undefined, undefined, 'shared')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await right.resume('shared', 'next')).persisted).toBe(true);
  } finally {
    release.resolve();
    await Promise.allSettled([task]);
    await Promise.all([left.close(), right.close()]);
    for (const storage of stores) if (storage instanceof SqliteStorage) storage.close();
  }
});

it('JSONL 大附件外置后使用已落盘表示离线核验证书', async () => {
  const storage = new JsonlStorage(join(workspaceRoot, 'data'));
  const kernel = await AttestKernel.create({ workspaceRoot, workbench: false, storage, model,
    receipts: { certificates: true, issuerId: 'local' } });
  try {
    const result = await kernel.runTask('record', undefined, [{
      name: 'probe.pdf', mediaType: 'application/pdf', data: Buffer.alloc(220_000).toString('base64'),
    }], 'attachment');
    expect(result.certificateError).toBeUndefined();
    const history = await storage.load('attachment');
    expect(JSON.stringify(history)).toContain('attachments/');
    const signed = JSON.parse(readFileSync(join(kernel.certificatesDir!, 'attachment.json'), 'utf8'));
    expect(ExecutionCertificates.verify(history, signed, { trustStore: kernel.receipts!.trustStore() }))
      .toMatchObject({ ok: true, signatureChecked: true });
  } finally { await kernel.close(); }
});

it('回读的事件身份相同但正文变化时拒绝覆盖已签证书', async () => {
  const storage = new MemoryStorage();
  const kernel = await AttestKernel.create({ workspaceRoot, workbench: false, storage, model,
    receipts: { certificates: true, issuerId: 'local' } });
  try {
    const first = await kernel.runTask('record', undefined, undefined, 'sample');
    const read = () => readFileSync(join(kernel.certificatesDir!, 'sample.json'));
    const original = read();
    const load = storage.load.bind(storage);
    vi.spyOn(storage, 'load').mockImplementation(async (id) => {
      const events = await load(id);
      if (events.length > first.events.length) Object.assign(events[0]!, { payload: { changed: true } });
      return events;
    });
    const next = await kernel.resume('sample', 'again');
    expect(next.persisted).toBe(true);
    expect(next.certificateError).toMatch(/版本已变化/u);
    expect(read()).toEqual(original);
  } finally { await kernel.close(); }
});

it('自动证书文件不冲突；保存失败不重签历史，首次失败也能得到执行结果', async () => {
  const storage = new JsonlStorage(join(workspaceRoot, 'store'));
  const kernel = await AttestKernel.create({ workspaceRoot, workbench: false, storage, model,
    receipts: { certificates: true, issuerId: 'local' } });
  try {
    const run = (id: string) => kernel.runTask('record', undefined, undefined, id);
    await run('_ab_cd');
    await run('ab_cd');
    const dir = kernel.certificatesDir!;
    const ids = readdirSync(dir).map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')).certificate.sessionId);
    expect(ids.sort()).toEqual(['_ab_cd', 'ab_cd']);
    const read = () => readFileSync(join(dir, 'ab_cd.json'), 'utf8');
    const first = read();
    writeFileSync(join(dir, 'ab_cd.json'), JSON.stringify({ certificate: { sessionId: '_ab_cd' } }));
    expect((await kernel.resume('ab_cd', 'legacy')).certificateError).toMatch(/旧证书/u);
    expect(JSON.parse(read()).certificate.sessionId).toBe('_ab_cd');
    writeFileSync(join(dir, 'ab_cd.json'), first);
    vi.spyOn(storage, 'append').mockRejectedValue(new Error('disk full'));
    expect((await kernel.resume('ab_cd', 'next')).persisted).toBe(false);
    expect(read()).toBe(first);
    expect((await run('fresh')).persisted).toBe(false);
    expect(readdirSync(dir)).toHaveLength(2);
  } finally { await kernel.close(); }
});

it('R19 加密 JSONL 的完成回合重启后可分叉、续跑，存储层不泄露验证记录', async () => {
  const location = join(workspaceRoot, 'history');
  const encrypted = () => new EncryptedStorage(new JsonlStorage(location), new AesGcmTextCodec({
    keyFile: join(workspaceRoot, 'history.key'), envVar: 'TEST_CHECKPOINT_KEY',
  }));
  const open = () => AttestKernel.create({ workspaceRoot, workbench: false, storage: encrypted(), model });
  const first = await open();
  const original = await first.runTask('session-private-input').finally(() => first.close());
  const id = original.sessionId;
  const disk = new JsonlStorage(location);
  const raw = await disk.load(id);
  expect(JSON.stringify(raw)).not.toMatch(/session-private-input|stopReason/u);
  const next = await open();
  try {
    const [point] = await next.forkPoints(id);
    expect(point).toBeDefined();
    const child = await next.forkAt(id, point!);
    const resumed = await next.resume(child.sessionId, 'next');
    expect(resumed.persisted).toBe(true);
    expect(JSON.stringify(resumed.events)).toContain('session-private-input');
    expect((await encrypted().load(id)).filter(event => event.type === 'turn_verification')).toHaveLength(1);
    expect((await encrypted().load(child.sessionId)).at(-1)?.type).toBe('turn_verification');
  } finally {
    await next.close();
  }
});

it('R19 旧存储保留的验证事件外层类型可继续读取，其他类型不接受错误标记', async () => {
  const inner = new MemoryStorage();
  const encrypted = new EncryptedStorage(inner, new AesGcmTextCodec({
    keyFile: join(workspaceRoot, 'legacy.key'), envVar: 'TEST_CHECKPOINT_KEY',
  }));
  const event = {
    id: 'e1', type: 'turn_verification' as const, sessionId: 'old', timestamp: '2026-12-30T00:00:00.000Z',
    seq: 1, payload: { schemaVersion: 1, changes: [], phase: 'returned' },
  };
  await encrypted.save('old', [event]);
  const [stored] = await inner.load('old');
  expect(stored?.type).toBe('system');
  await inner.save('old', [{ ...stored!, type: event.type }]);
  expect(await encrypted.load('old')).toEqual([event]);
  await inner.save('old', [{ ...stored!, type: 'assistant' }]);
  await expect(encrypted.load('old')).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
  await encrypted.save('old', [{ ...event, type: 'system', payload: { content: 'note' } }]);
  const [system] = await inner.load('old');
  await inner.save('old', [{ ...system!, type: 'turn_verification' }]);
  await expect(encrypted.load('old')).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
});
