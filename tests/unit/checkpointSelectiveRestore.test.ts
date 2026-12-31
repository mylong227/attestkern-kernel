import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test, vi } from 'vitest';
import { RequiredObserverError } from '../../src/contracts/errors/requiredObserverError.ts';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { AttestKernel, PassthroughSandbox, type ApprovalPort } from '../../src/index.ts';
import { metadata, policy } from '../fixtures/organizationPolicy.ts';
import { conditionalFileSet } from '../../src/kernel/util/api/fileAccess.ts';
import { CheckpointRollbackJournal } from '../../src/kernel/adapters/storage/checkpointRollbackJournal.ts';
import { RollbackTool } from '../../src/kernel/adapters/tool/git/rollbackTool.ts';
import { CheckpointManager } from '../../src/kernel/adapters/storage/checkpointManager.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { GitWorkspaceSnapshot } from '../../src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts';

const hash = (content: string) => createHash('sha256').update(content).digest('hex');
const interrupted = new AttestError(ErrorCode.INTERNAL_ERROR, '模拟中断');
const input: SessionEvent = {
  id: 'u', type: 'user', seq: 1, sessionId: 's', timestamp: '2026-12-30T00:00:00.000Z',
  payload: { content: '保留这条约束' },
};
const changes = [
  { path: 'A', before: hash('oldA'), after: hash('agentA') },
  { path: 'B', before: hash('oldB'), after: hash('agentB') },
  { path: 'created', before: null, after: hash('new') },
];
const written: SessionEvent = {
  ...input, id: 'w', type: 'turn_verification', seq: 2,
  payload: { schemaVersion: 1, changes },
};
const history = [input, written];

const prepare = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'restore-files-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  const root = join(dir, 'workspace');
  await mkdir(root);
  vi.stubEnv('ATTESTKERN_HOME', join(dir, 'home'));
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const read = (name: string) => readFile(join(root, name), 'utf8');
  const write = (name: string, content: string) => writeFile(join(root, name), content);
  const rewind = vi.fn(async () => true);
  const filesChanged = vi.fn();
  const restart = (boundary?: typeof changes, historyChanged = (_sessionId: string) => {}) => {
    const storage = new JsonlStorage(join(dir, 'sessions'));
    const git = new GitWorkspaceSnapshot();
    const snapshotter = {
      name: git.name,
      capture: async () => ({ root, entries: [
        { relPath: 'A', content: await read('A') }, { relPath: 'B', content: await read('B') },
        { relPath: 'created', content: null },
      ] }),
      preview: git.preview.bind(git), restore: vi.fn(git.restore.bind(git)),
    };
    const manager = new CheckpointManager(storage, { workspaceRoot: root, snapshotter, rewind: { rewind }, filesChanged, historyChanged, changes: () => boundary });
    return { manager, storage, restore: snapshotter.restore };
  };
  const state = restart();
  const { manager, storage } = state;
  await write('A', 'oldA');
  await write('B', 'oldB');
  await storage.save('s', [input]);
  await manager.snapshot('s', 'other');
  await manager.snapshot('s', 'K');
  await write('A', 'agentA');
  await write('B', 'agentB');
  await write('created', 'new');
  await storage.save('s', history);
  const confirm = async (paths: string[]) => {
    const { previewId } = await manager.previewFiles('s', 'K', paths);
    assert.ok(previewId);
    return { paths, previewId };
  };
  const folder = join(root, '.attestkern-checkpoints', hash(storage.location), 's');
  return { ...state, root, read, write, rewind, filesChanged, restart, confirm, folder };
};

test('R11-1/2 只撤销所选写入，不删除历史、重置活动回合或覆盖用户修改', async () => {
  const { manager, storage, read, write, rewind, filesChanged, confirm } = await prepare();
  const both = await confirm(['A', 'B']);
  await write('B', 'user');
  await assert.rejects(manager.restoreFiles('s', 'K', both));
  assert.equal(await read('A'), 'agentA');
  assert.equal(await read('B'), 'user');
  assert.deepEqual(await storage.load('s'), history);
  const joint = await manager.preview('s', 'K');
  assert.equal(joint.mode, 'rollback');
  assert.equal(joint.previewId, undefined);
  assert.equal(joint.entries[1]?.action, 'conflict');
  const paths = ['created', 'A'];
  const preview = await manager.previewFiles('s', 'K', paths);
  assert.equal(preview.mode, 'files');
  assert.deepEqual(preview.ignored, ['B']);
  assert.deepEqual(preview.entries.map(entry => entry.action), ['would-write', 'would-delete']);
  assert.ok(preview.previewId);
  const confirmation = { paths, previewId: preview.previewId };
  await manager.restoreFiles('s', 'K', confirmation);
  assert.equal(await read('A'), 'oldA');
  assert.equal(await read('B'), 'user');
  await assert.rejects(read('created'), { code: 'ENOENT' });
  const saved = await storage.load('s');
  assert.deepEqual(saved.slice(0, 2), history);
  assert.equal(saved.length, 3);
  assert.equal(saved[2]?.seq, 3);
  assert.equal(saved[2]?.type, 'turn_verification');
  assert.deepEqual(saved[2]?.payload, {
    schemaVersion: 1, operation: 'files', label: 'K',
    changes: [{ path: 'A', before: hash('agentA'), after: hash('oldA') }, { path: 'created', before: hash('new'), after: null }],
    verification: { schemaVersion: 1, state: 'stale', reason: 'files-restored' },
    review: { state: 'stale', reason: 'files-restored' },
  });
  assert.equal(rewind.mock.calls.length, 0);
  assert.deepEqual(filesChanged.mock.calls, [['s', ['A', 'created']]]);
  await assert.rejects(manager.restoreFiles('s', 'K', confirmation));
  assert.deepEqual(await storage.load('s'), saved);
  assert.equal((await manager.previewFiles('s', 'K', paths)).entries[0]?.action, 'keep');
});

test.each([true, false])('回滚提交后历史观察者异常，只有强制审计失败保留恢复日志 %s', async required => {
  const { restart, read } = await prepare();
  const notify = vi.fn(() => { throw required ? new RequiredObserverError('observe', interrupted) : interrupted; });
  const { manager } = restart(undefined, notify);
  const { previewId } = await manager.previewFiles('s', 'K', ['A']);
  assert.ok(previewId);
  const applied = manager.restoreFiles('s', 'K', { paths: ['A'], previewId });
  if (required) await assert.rejects(applied, { code: 'VERIFICATION_FAILED' });
  else await applied;
  assert.equal(await read('A'), 'oldA');
  assert.equal(manager.pendingRecovery('s'), required);
  assert.deepEqual(notify.mock.calls, [['s']]);
  if (required) {
    await restart().manager.recover('s');
    assert.equal(manager.pendingRecovery('s'), false);
  }
});

test('覆盖文件检查点时无法生成新快照，旧版本不能静默退化成只保存事件', async () => {
  const { manager, root, restart, write } = await prepare();
  await rm(join(root, 'A'));
  await assert.rejects(manager.snapshot('s', 'K'), { code: 'CONFLICT' });
  await write('A', 'agentA');
  assert.ok((await restart().manager.previewFiles('s', 'K', ['A'])).previewId);
});

test('同一回合写 A、建立检查点、再写 A，重开后仅恢复检查点之后的变化', async () => {
  const { restart, storage, write, read } = await prepare();
  const { manager } = restart([changes[0]!]);
  await storage.save('s', [input]);
  manager.registerLiveEvents('s', () => [input], () => 'turn');
  await manager.snapshot('s', 'middle');
  manager.unregisterLiveEvents('s');
  await write('A', 'second');
  const aggregate = [{ path: 'A', before: hash('oldA'), after: hash('second') }];
  await storage.save('s', [input, { ...written, payload: { schemaVersion: 1, turnId: 'turn', changes: aggregate } }]);
  const fresh = restart().manager;
  const preview = await fresh.previewFiles('s', 'middle', ['A']);
  assert.ok(preview.previewId);
  await fresh.restoreFiles('s', 'middle', { previewId: preview.previewId, paths: ['A'] });
  assert.equal(await read('A'), 'agentA');
});

test.each(['checkpoint:s:K:next', 'checkpoint_index:s'])('覆盖同名检查点写入 %s 失败不损坏旧快照', async failure => {
  const { manager, restart, storage, read } = await prepare();
  const save = storage.save.bind(storage);
  const fault = vi.spyOn(storage, 'save').mockImplementation((id, events) => {
    if (id === failure) return Promise.reject(interrupted);
    return save(id, events);
  });
  await assert.rejects(manager.snapshot('s', 'K'), interrupted);
  fault.mockRestore();
  const fresh = restart().manager;
  const preview = await fresh.previewFiles('s', 'K', ['A']);
  assert.ok(preview.previewId);
  await fresh.restoreFiles('s', 'K', { paths: ['A'], previewId: preview.previewId });
  assert.equal(await read('A'), 'oldA');
  await fresh.snapshot('s', 'K');
  assert.equal((await restart().manager.previewFiles('s', 'K', ['A'])).entries[0]?.action, 'keep');
  await fresh.snapshot('s', 'K');
});

test('链接工作树以实际 index 建立回滚身份，index.lock 存在时拒绝回滚', async () => {
  const { root } = await prepare();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init');
  git('add', 'A');
  git('-c', 'user.name=unit', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'base');
  const linked = join(root, '..', 'linked');
  git('worktree', 'add', '--detach', linked, 'HEAD');
  const original = { root: linked, entries: [{ relPath: 'A', content: 'agentA' }] };
  await writeFile(join(linked, 'A'), 'modified');
  const current = await conditionalFileSet.capture(linked, original);
  await conditionalFileSet.replace(linked, original, { ...current.files, identity: current.identity });
  assert.equal(await readFile(join(linked, 'A'), 'utf8'), 'agentA');
  await writeFile(join(git('-C', linked, 'rev-parse', '--absolute-git-dir'), 'index.lock'), '');
  await assert.rejects(conditionalFileSet.identity(linked));
});

test('R11-2 绑定标签、模式、路径集合、历史头和活动会话', async () => {
  const { manager, storage, confirm, read, restore } = await prepare();
  for (const paths of [[], ['A', 'A'], ['../A'], ['missing'], ['A', 'B', 'created', 'extra']]) {
    await assert.rejects(manager.previewFiles('s', 'K', paths));
  }
  await assert.rejects(manager.restoreFiles('s', 'other', await confirm(['A'])));
  await assert.rejects(manager.rollback('s', 'K', (await confirm(['A'])).previewId));
  const joint = await manager.preview('s', 'K');
  assert.ok(joint.previewId);
  await assert.rejects(manager.restoreFiles('s', 'K', { paths: ['A', 'B', 'created'], previewId: joint.previewId }));
  await assert.rejects(manager.restoreFiles('s', 'K', { ...await confirm(['A']), paths: ['B'] }));
  const live = await confirm(['A']);
  manager.registerLiveEvents('s', () => history);
  try {
    await assert.rejects(manager.restoreFiles('s', 'K', live));
  } finally {
    manager.unregisterLiveEvents('s');
  }
  const changed = await confirm(['A']);
  await storage.save('s', [input, { ...written, id: 'replacement' }]);
  await assert.rejects(manager.restoreFiles('s', 'K', changed));
  const replaced = await confirm(['A']);
  await manager.snapshot('s', 'K');
  await assert.rejects(manager.restoreFiles('s', 'K', replaced));
  assert.equal(restore.mock.calls.length, 0);
  assert.equal(await read('A'), 'agentA');
  assert.equal(await read('B'), 'agentB');
});

test.each(['first-write', 'after-save'])('R11-3 仅文件恢复中断于 %s，重启两次只补偿一次', async point => {
  const { manager, storage, confirm, read, write, restore, restart, rewind } = await prepare();
  const approval = await confirm(['A', 'created']);
  if (point === 'first-write') {
    restore.mockImplementationOnce(async () => { await write('A', 'oldA'); throw interrupted; });
  } else {
    const apply = restore.getMockImplementation()!;
    restore.mockImplementationOnce(apply);
    const save = storage.save.bind(storage);
    vi.spyOn(storage, 'save').mockImplementationOnce(async (id, events) => { await save(id, events); throw interrupted; });
  }
  restore.mockRejectedValueOnce(interrupted);
  await assert.rejects(manager.restoreFiles('s', 'K', approval), AggregateError);
  assert.equal(manager.pendingRecovery('s'), true);
  assert.equal(await read('A'), 'oldA');
  assert.equal((await storage.load('s')).length, point === 'first-write' ? 2 : 3);
  await assert.rejects(manager.restoreFiles('s', 'K', approval));
  await assert.rejects(manager.rollback('s', 'K'));
  for (const expected of [1, 0]) {
    const next = restart();
    await next.manager.recover('s');
    assert.equal(next.restore.mock.calls.length, expected);
    assert.deepEqual(await next.storage.load('s'), history);
    assert.equal(await read('A'), 'agentA');
    assert.equal(await read('created'), 'new');
    assert.equal(next.manager.pendingRecovery('s'), false);
  }
  assert.equal(rewind.mock.calls.length, 0);
});

test('R11-3 联合回滚已提交但活动回卷失败，重启不重复改动或删除文件', async () => {
  const { manager, read, rewind, restart, folder, storage, root } = await prepare();
  const { previewId } = await manager.preview('s', 'K');
  assert.ok(previewId);
  rewind.mockRejectedValueOnce(interrupted);
  await assert.rejects(manager.rollback('s', 'K', previewId));
  assert.equal(manager.pendingRecovery('s'), true);
  const log = join(folder, 'rollback-recovery.files.json');
  const second = new CheckpointRollbackJournal(log, storage, new GitWorkspaceSnapshot(), root);
  await assert.rejects(second.apply('s', history, undefined), { code: ErrorCode.CONFLICT });
  assert.deepEqual(await storage.load('s'), [input]);
  for (const index of [1, 2]) {
    const next = restart();
    await next.manager.recover('s');
    assert.deepEqual(await next.storage.load('s'), [input]);
    assert.equal(next.restore.mock.calls.length, 0, 'restart ' + index);
    assert.equal(await read('A'), 'oldA');
    await assert.rejects(read('created'), { code: 'ENOENT' });
  }
  assert.deepEqual(rewind.mock.calls, [['s', 1], ['s', 1]]);
});

test('R11-4 过晚、分歧、范围缺失或无法确认写入时联合回滚不碰两侧', async () => {
  const { manager, storage, read, restore } = await prepare();
  for (const events of [
    [], [{ ...input, id: 'unrelated' }],
    [input, { ...written, payload: { schemaVersion: 1, changes: [...changes, { ...changes[0], path: 'outside' }] } }],
    [input, { ...written, payload: { schemaVersion: 1 } }],
  ]) {
    await storage.save('s', events);
    assert.equal((await manager.preview('s', 'K')).previewId, undefined);
    await assert.rejects(manager.rollback('s', 'K'));
    assert.deepEqual(await storage.load('s'), events);
    assert.equal(await read('A'), 'agentA');
  }
  assert.equal(restore.mock.calls.length, 0);
});

test('R11-2 真实 Git 工作区通过宿主策略批准，模型提供确认值不生效，暂存区变化会阻止恢复', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'host-files-'));
  const root = join(dir, 'workspace');
  await mkdir(root);
  vi.stubEnv('ATTESTKERN_HOME', join(dir, 'home'));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root, stdio: 'ignore', env: {
      ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    },
  });
  git('init', '-q');
  const a = join(root, 'A');
  const b = join(root, 'B');
  await writeFile(a, 'oldA');
  await writeFile(b, 'oldB');
  git('add', '--', 'A', 'B');
  const storage = new JsonlStorage(join(dir, 'sessions'));
  const manager = new CheckpointManager(storage, { workspaceRoot: root, snapshotter: new GitWorkspaceSnapshot() });
  await storage.save('s', [input]);
  await manager.snapshot('s', 'K');
  await writeFile(a, 'agentA');
  await writeFile(b, 'agentB');
  await writeFile(join(root, 'created'), 'new');
  await storage.save('s', history);
  const decide = vi.fn<ApprovalPort['decide']>().mockResolvedValue('allow').mockResolvedValueOnce('deny');
  const kernel = await AttestKernel.create({
    workspaceRoot: root, model: { name: 'unused', generate: async () => ({ text: 'unused' }) },
    workbench: false, receipts: false, telemetry: false, storage,
    config: { toolCache: { enabled: true, maxEntries: 8 } },
    approvals: { name: 'host', permitsEverything: false, decide }, sandbox: new PassthroughSandbox(),
  });
  try {
    const joint = await kernel.previewRollback('s', 'K');
    assert.ok(joint.previewId);
    const simulated = await RollbackTool.makeRollbackHandler(manager)({
      id: 'model', name: 'rollback', arguments: { label: 'K', previewId: joint.previewId },
    }, { sessionId: 's', workspaceRoot: root });
    assert.equal(simulated.ok, false);
    await assert.rejects(kernel.rollback('s', 'K', ''));
    const paths = ['A'];
    const approve = async () => {
      const { previewId } = await kernel.previewFiles('s', 'K', paths);
      assert.ok(previewId);
      return { previewId, paths };
    };
    await assert.rejects(kernel.restoreFiles('s', 'K', await approve()), { code: ErrorCode.PERMISSION_DENIED });
    assert.equal(decide.mock.calls.length, 1);
    assert.equal(await readFile(a, 'utf8'), 'agentA');
    assert.deepEqual(await storage.load('s'), history);
    const readThroughTools = () => kernel.runtime.tools.execute({
      id: 'read-current', name: 'read_file', arguments: { path: 'A' },
    }, { sessionId: 's', workspaceRoot: root });
    assert.match((await readThroughTools()).output!, /agentA/);
    await kernel.restoreFiles('s', 'K', await approve());
    assert.match((await readThroughTools()).output!, /oldA/);
    assert.equal(await readFile(a, 'utf8'), 'oldA');
    assert.equal(await readFile(b, 'utf8'), 'agentB');
    const restored = await kernel.sessionView('s');
    assert.deepEqual(restored.events.slice(0, history.length), history);
    const rollback = await kernel.previewRollback('s', 'K');
    assert.ok(rollback.previewId, JSON.stringify(rollback));
    git('add', '--', 'B');
    await assert.rejects(kernel.rollback('s', 'K', rollback.previewId));
    assert.equal(await readFile(b, 'utf8'), 'agentB');
    assert.deepEqual((await kernel.sessionView('s')).events, restored.events);
  } finally {
    await kernel.close();
  }
});

test('R11-3 恢复日志被换成指向工作区文件的硬链接时拒绝补偿，不改动任一侧', async () => {
  const { manager, root, folder, read, storage, restore } = await prepare();
  const path = join(folder, 'rollback-recovery.files.json');
  await link(join(root, 'A'), path);
  await assert.rejects(manager.recover('s'), { code: ErrorCode.CONFLICT });
  assert.equal(await read('A'), 'agentA');
  assert.equal(await readFile(path, 'utf8'), 'agentA');
  assert.deepEqual(await storage.load('s'), history);
  assert.equal(restore.mock.calls.length, 0);
});

test('R11-2 联合回滚确认后出现活动会话须拒绝，重新预览后返回实际恢复范围', async () => {
  const { manager, read, storage } = await prepare();
  const { previewId } = await manager.preview('s', 'K');
  assert.ok(previewId);
  manager.registerLiveEvents('s', () => history);
  try {
    await assert.rejects(manager.rollback('s', 'K', previewId), { code: ErrorCode.SESSION_BUSY });
    assert.deepEqual(await storage.load('s'), history);
    assert.equal(await read('A'), 'agentA');
  } finally {
    manager.unregisterLiveEvents('s');
  }
  const confirmed = await manager.preview('s', 'K');
  assert.ok(confirmed.previewId);
  const restored = await manager.rollback('s', 'K', confirmed.previewId);
  assert.equal(restored.restored, 'events-and-files');
  assert.deepEqual(await storage.load('s'), [input]);
  assert.equal(await read('A'), 'oldA');
});

test('R11-3 原组织的文件恢复中断后，未受管的读取不能落盘补偿', async () => {
  const { manager, storage, root, confirm, restore, write, read } = await prepare();
  const managed: SessionEvent = {
    ...input, seq: 3, id: 'integration', type: 'effect',
    payload: { kind: 'parent-integration', organization: metadata() },
  };
  await storage.save('s', [...history, managed]);
  restore.mockImplementationOnce(async () => { await write('A', 'oldA'); throw interrupted; });
  restore.mockRejectedValueOnce(interrupted);
  await assert.rejects(manager.restoreFiles('s', 'K', await confirm(['A'])), AggregateError);
  const open = (authorized: boolean) => AttestKernel.create({
    workspaceRoot: root, storage, workbench: false, receipts: false,
    model: { name: 'unused', generate: async () => ({ text: 'unused' }) },
    ...(authorized && { config: { authZenPolicy: policy(root) } }),
  });
  const local = await open(false);
  try {
    await assert.rejects(local.sessionView('s'), { code: ErrorCode.PERMISSION_DENIED });
    assert.equal(manager.pendingRecovery('s'), true);
    assert.equal(await read('A'), 'oldA');
    assert.deepEqual(await storage.load('s'), [...history, managed]);
  } finally {
    await local.close();
  }
  const owner = await open(true);
  try {
    assert.equal((await owner.sessionView('s')).recovery, 'completed');
    assert.equal(manager.pendingRecovery('s'), false);
    assert.equal(await read('A'), 'agentA');
  } finally {
    await owner.close();
  }
});

test('R11-2 在确认和写锁之间发生历史漂移，保留并发提交的内容', async () => {
  const { manager, storage, confirm, read } = await prepare();
  const approval = await confirm(['A']);
  const load = storage.load.bind(storage);
  let changed = false;
  const updated = [...history, { ...input, seq: 3, id: 'next' }];
  vi.spyOn(storage, 'load').mockImplementation(async id => {
    const snapshot = await load(id);
    if (id === 's' && !changed) {
      changed = true;
      await storage.save(id, updated);
    }
    return snapshot;
  });
  await assert.rejects(manager.restoreFiles('s', 'K', approval), { code: ErrorCode.CONFLICT });
  assert.deepEqual(await storage.load('s'), updated);
  assert.equal(await read('A'), 'agentA');
  await assert.rejects(manager.previewFiles('s', 'K', 'A' as unknown as string[]), { code: ErrorCode.INVALID_ARGUMENT });
});

test('R11-3 旧事件没有序号时接续编号，最大安全序号禁止再追加，缺少恢复范围不能开始事务', async () => {
  const { storage, root, read, folder } = await prepare();
  const path = join(folder, 'lower-level.json');
  const files = { root, entries: [{ relPath: 'A', content: 'oldA' }] };
  const request = {
    files, preview: (await conditionalFileSet.capture(root, files)).proof,
    label: 'K', timestamp: input.timestamp,
  };
  const journal = new CheckpointRollbackJournal(path, storage, new GitWorkspaceSnapshot(), root);
  const unchecked = new CheckpointRollbackJournal(path, storage, undefined, root);
  await assert.rejects(unchecked.restoreFiles('s', () => {}, request), { code: ErrorCode.CONFLICT });
  await storage.save('s', [{ ...input, seq: Number.MAX_SAFE_INTEGER }]);
  await assert.rejects(journal.restoreFiles('s', () => {}, request), { code: ErrorCode.LIMIT_EXCEEDED });
  assert.equal(await read('A'), 'agentA');
  const { seq: _seq, ...old } = input;
  await storage.save('s', [old]);
  await journal.restoreFiles('s', () => {}, request);
  const restored = await storage.load('s');
  assert.deepEqual(restored[0], old);
  assert.equal(restored[1]?.seq, 2);
  assert.equal(await read('A'), 'oldA');
});

test('R11 工具只回退事件时说明操作范围，涉及文件冲突必须由宿主重新确认', async () => {
  const { storage, root, manager } = await prepare();
  const request = { id: 'rollback', name: 'rollback', arguments: { label: 'K' } };
  const context = { sessionId: 's', workspaceRoot: root };
  const blocked = await RollbackTool.makeRollbackHandler(manager)(request, context);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error!, /宿主/u);
  const eventsOnly = new CheckpointManager(storage, { workspaceRoot: root });
  await eventsOnly.snapshot('s', 'history');
  const invoke = RollbackTool.makeRollbackHandler(eventsOnly);
  const result = await invoke({ ...request, arguments: { label: 'history' } }, context);
  assert.equal(result.ok, true);
  assert.match(String(result.output), /仅回退历史/u);
  const missing = await invoke({ ...request, arguments: { label: 'unknown' } }, context);
  assert.equal(missing.ok, false);
  assert.doesNotMatch(missing.error!, /核对并确认恢复范围/u);
});

test('R11-3 不可信恢复日志不允许分叉、继续或写回，修复日志后只读接口报告补偿完成', async () => {
  const { manager, storage, confirm, restore, write, read, root, folder } = await prepare();
  restore.mockImplementationOnce(async () => { await write('A', 'oldA'); throw interrupted; });
  restore.mockRejectedValueOnce(interrupted);
  await assert.rejects(manager.restoreFiles('s', 'K', await confirm(['A'])), AggregateError);
  const journal = join(folder, 'rollback-recovery.files.json');
  const original = await readFile(journal, 'utf8');
  const state = JSON.parse(original);
  assert.equal(state.mode, 'files');
  assert.equal(state.version, 3);
  state.afterEvents.at(-1).payload.changes = [];
  await writeFile(journal, JSON.stringify(state));
  const generate = vi.fn(async () => ({ text: 'unexpected' }));
  const kernel = await AttestKernel.create({
    workspaceRoot: root, storage, model: { name: 'unused', generate }, workbench: false, receipts: false, telemetry: false,
  });
  try {
    await assert.rejects(kernel.forkPoints('s'));
    await assert.rejects(kernel.resume('s', 'unsafe'));
    const deferred = await kernel.sessionView('s');
    assert.equal(deferred.recovery, 'deferred');
    assert.deepEqual(deferred.events, history);
    assert.equal(await read('A'), 'oldA');
    assert.equal(manager.pendingRecovery('s'), true);
    await writeFile(journal, original);
    assert.equal((await kernel.sessionView('s')).recovery, 'completed');
    assert.equal(await read('A'), 'agentA');
    assert.equal((await kernel.sessionView('s')).recovery, 'none');
    assert.equal(generate.mock.calls.length, 0);
  } finally {
    await kernel.close();
  }
});

test('R11-2 确认后替换快照内容拒绝执行；恢复期间用户新增路径不影响未选择的路径', async () => {
  const { manager, confirm, folder, storage, read } = await prepare();
  const file = join(folder, 'K.files.json');
  const approval = await confirm(['A']);
  const bytes = await readFile(file, 'utf8');
  await writeFile(file, bytes.replace('oldA', 'evil'));
  await assert.rejects(manager.restoreFiles('s', 'K', approval), { code: ErrorCode.STORAGE_CORRUPT });
  assert.equal(await read('A'), 'agentA');
  assert.deepEqual(await storage.load('s'), history);
  await writeFile(file, bytes);
  const untracked = { ...written, payload: { schemaVersion: 1, changes: [...changes, { path: 'D', before: null, after: hash('D') }] } };
  await storage.save('s', [input, untracked]);
  const subset = await manager.previewFiles('s', 'K', ['B']);
  assert.deepEqual(subset.ignored, ['A', 'created', 'D']);
  assert.ok(subset.previewId);
  await manager.restoreFiles('s', 'K', { previewId: subset.previewId, paths: ['B'] });
  assert.equal(await read('A'), 'agentA');
  assert.equal(await read('B'), 'oldB');
});

test('R11/R19 换组织或移除组织配置后不能恢复或分叉受管会话', async () => {
  const { root, storage } = await prepare();
  const host = (id?: string) => AttestKernel.create({
    workspaceRoot: root, storage, workbench: false, receipts: false, telemetry: false,
    approvals: { name: 'host', permitsEverything: false, decide: async () => 'allow' },
    sandbox: new PassthroughSandbox(), model: { name: 'text', generate: async () => ({ text: 'done' }) },
    config: { auditRecords: true, ...(id && { authZenPolicy: policy(root, { ...metadata(), id }) }) },
  });
  const owner = await host('ops');
  try {
    const first = await owner.runTask('original');
    const id = first.sessionId;
    await new CheckpointManager(storage, { workspaceRoot: root }).snapshot(id, 'trusted');
    await owner.resume(id, 'must not be removed');
    const original = await storage.load(id);
    const [point] = await owner.forkPoints(id);
    assert.ok(point);
    const child = await owner.forkAt(id, point);
    for (const org of ['other', undefined]) {
      const outside = await host(org);
      try {
        await assert.rejects(outside.forkPoints(id), { code: ErrorCode.PERMISSION_DENIED });
        await assert.rejects(outside.forkAt(id, { ...point, seq: -1 }), { code: ErrorCode.PERMISSION_DENIED });
        await assert.rejects(outside.forkAt(id, point), { code: ErrorCode.PERMISSION_DENIED });
        await assert.rejects(outside.resume(child.sessionId, 'out of scope'), { code: ErrorCode.PERMISSION_DENIED });
        await assert.rejects(outside.previewRollback(id, 'trusted'), { code: ErrorCode.PERMISSION_DENIED });
        const preview = await owner.previewRollback(id, 'trusted');
        assert.ok(preview.previewId);
        await assert.rejects(outside.rollback(id, 'trusted', preview.previewId), { code: ErrorCode.PERMISSION_DENIED });
        assert.deepEqual(await storage.load(id), original);
      } finally {
        await outside.close();
      }
    }
  } finally {
    await owner.close();
  }
});

test('R11 宿主联合回滚不能与在途模型竞争，空闲后重新预览才可回卷', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rollback-in-flight-'));
  const root = join(dir, 'workspace');
  await mkdir(root);
  vi.stubEnv('ATTESTKERN_HOME', join(dir, 'home'));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const storage = new JsonlStorage(join(dir, 'sessions'));
  const checkpoints = new CheckpointManager(storage, { workspaceRoot: root });
  const start = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const kernel = await AttestKernel.create({
    workspaceRoot: root, storage, workbench: false, receipts: false, telemetry: false,
    approvals: { name: 'host', permitsEverything: false, decide: async () => 'allow' },
    sandbox: new PassthroughSandbox(),
    model: { name: 'delayed', generate: async () => {
      start.resolve();
      await release.promise;
      return { text: 'delayed answer' };
    } },
  });
  try {
    await storage.save('s', [input]);
    await checkpoints.snapshot('s', 'K');
    const task = kernel.resume('s', 'in-flight question');
    try {
      await start.promise;
      const preview = await kernel.previewRollback('s', 'K');
      assert.equal(preview.coverage, 'events-only');
      if (preview.previewId) {
        await assert.rejects(kernel.rollback('s', 'K', preview.previewId), { code: ErrorCode.SESSION_BUSY });
      }
    } finally {
      release.resolve();
      await task;
    }
    const completed = await kernel.sessionView('s');
    assert.match(JSON.stringify(completed.events), /in-flight question/u);
    assert.match(JSON.stringify(completed.events), /delayed answer/u);
    const next = await kernel.previewRollback('s', 'K');
    assert.ok(next.previewId);
    await kernel.rollback('s', 'K', next.previewId);
    assert.deepEqual(await storage.load('s'), [input]);
  } finally {
    await kernel.close();
  }
});
