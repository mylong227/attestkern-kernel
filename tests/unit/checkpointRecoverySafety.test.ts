import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';
import type { FileSnapshot } from '../../src/contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { CheckpointRollbackJournal } from '../../src/kernel/adapters/storage/checkpointRollbackJournal.ts';
import { CheckpointManager } from '../../src/kernel/adapters/storage/checkpointManager.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { GitWorkspaceSnapshot } from '../../src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const fixture = async () => {
  const parent = await mkdtemp(join(tmpdir(), 'rollback-safety-'));
  roots.push(parent);
  const root = join(parent, 'workspace');
  await mkdir(root);
  const path = join(parent, 'journal.json');
  const storage = new MemoryStorage();
  const snapshot = new GitWorkspaceSnapshot();
  const file = join(root, 'sample.txt');
  const journal = new CheckpointRollbackJournal(path, storage, snapshot, root);
  const target = (content: string | null): FileSnapshot => ({ root, entries: [{ relPath: 'sample.txt', content }] });
  const interrupted = async (image: FileSnapshot, phase: 'prepared' | 'committed') => {
    const failing = new CheckpointRollbackJournal(path, storage, {
      name: 'interrupted', capture: workspace => snapshot.capture(workspace),
      restore: async () => { throw new AttestError(ErrorCode.INTERNAL_ERROR, 'interruption'); },
    }, root);
    await assert.rejects(failing.apply('s', [], image), AggregateError);
    const state = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(state.phase, 'prepared');
    if (phase === 'committed') await writeFile(path, JSON.stringify({ ...state, phase }));
  };
  return { parent, root, path, file, storage, snapshot, target, journal, interrupted };
};

test('回滚拒绝跳过项、错误会话和非法日志，释放会话锁后仍可写入', async () => {
  const { root, path, storage, journal } = await fixture();
  await assert.rejects(journal.apply('s', [], {
    root, entries: [{ relPath: 'sample.txt', content: null, skipped: true }],
  }), { code: 'CONFLICT' });
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  const event = { id: 'other', sessionId: 'other', type: 'user', payload: 'other', timestamp: 't1', seq: 1 };
  const valid = { version: 1, sessionId: 's', phase: 'committed', beforeEvents: [], afterEvents: [] };
  for (const [value, code] of [
    [{ ...valid, sessionId: 'other' }, 'INVALID_ARGUMENT'],
    [{ ...valid, afterEvents: [event] }, 'STORAGE_CORRUPT'],
    [{ ...valid, beforeFiles: { root } }, 'INVALID_ARGUMENT'],
    [{ ...valid, workspaceIdentity: 'bad' }, 'INVALID_ARGUMENT'],
    [{ ...valid, version: 2, operationId: 'bad' }, 'INVALID_ARGUMENT'],
    [{ ...valid, phase: 'unexpected' }, 'INVALID_ARGUMENT'],
    [{ ...valid, afterEvents: ['not-an-event'] }, 'INVALID_ARGUMENT'],
  ] as const) {
    await writeFile(path, JSON.stringify(value));
    await assert.rejects(journal.recover('s'), { code });
    assert.equal(await readFile(path, 'utf8'), JSON.stringify(value));
  }
  await storage.save('s', []);
  assert.deepEqual(await storage.load('s'), []);
});

test('恢复遇到不可用适配器和错误的写后内容，拒绝给出已恢复结论', async () => {
  const { root, path, file, target, storage, snapshot, interrupted, journal } = await fixture();
  await writeFile(file, 'before');
  await interrupted(target('after'), 'committed');
  const original = await readFile(path);
  const unavailable = new CheckpointRollbackJournal(path, storage, undefined, root);
  await assert.rejects(unavailable.recover('s'), { code: 'NOT_CONFIGURED' });
  const noop = new CheckpointRollbackJournal(path, storage, {
    name: 'no-write', capture: workspace => snapshot.capture(workspace), restore: async () => undefined,
  }, root);
  await assert.rejects(noop.recover('s'), { code: 'CONFLICT' });
  assert.deepEqual(await readFile(path), original);
  assert.equal(await readFile(file, 'utf8'), 'before');
  await journal.recover('s');
  assert.equal(await readFile(file, 'utf8'), 'after');
});

test('回滚恢复正在提交时日志被替换，不得清理新操作的记录', async () => {
  const { path, storage } = await fixture();
  const original = JSON.stringify({ version: 1, sessionId: 's', phase: 'committed', beforeEvents: [], afterEvents: [] });
  const changed = original.replace('committed', 'prepared');
  await writeFile(path, original);
  const journal = new CheckpointRollbackJournal(path, {
    name: 'replaced', load: session => storage.load(session),
    save: async (session, events) => {
      await storage.save(session, events);
      await writeFile(path, changed);
    },
  }, undefined, undefined);
  await assert.rejects(journal.recover('s'), { code: 'CONFLICT' });
  assert.equal(await readFile(path, 'utf8'), changed);
});

test('恢复时日志存在硬链接或写入后根目录换身，即使字节一致也不得确认成功', async () => {
  const { parent, root, path, file, target, storage, snapshot, interrupted, journal } = await fixture();
  await writeFile(file, 'before');
  await interrupted(target('after'), 'committed');
  const original = await readFile(path);
  const linked = join(parent, 'duplicate-log');
  await link(path, linked);
  await assert.rejects(journal.recover('s'), { code: 'CONFLICT' });
  assert.deepEqual(await readFile(linked), original);
  await unlink(linked);
  const switched = new CheckpointRollbackJournal(path, storage, {
    name: 'switched-root', capture: workspace => snapshot.capture(workspace),
    restore: async () => {
      await rename(root, join(parent, 'previous'));
      await mkdir(root);
      await writeFile(file, 'after');
    },
  }, root);
  await assert.rejects(switched.recover('s'), /回滚未能确认文件已就位/u);
  assert.deepEqual(await readFile(path), original);
  assert.equal(await readFile(file, 'utf8'), 'after');
  assert.equal(await readFile(join(parent, 'previous', 'sample.txt'), 'utf8'), 'before');
});

test('带文件快照的检查点拒绝缺少适配器、错误工作区与不能独立读取的目标', async () => {
  const { parent, root, file, target, storage, snapshot } = await fixture();
  const stateDir = join(parent, 'state');
  const snapshotter = {
    name: snapshot.name, capture: async () => target('original'),
    restore: snapshot.restore.bind(snapshot), preview: snapshot.preview.bind(snapshot),
  };
  await writeFile(file, 'original');
  const manager = new CheckpointManager(storage, { stateDir, workspaceRoot: root, snapshotter });
  await manager.snapshot('s', 'label');
  const unsupported = new CheckpointManager(storage, { stateDir, workspaceRoot: root });
  await assert.rejects(unsupported.rollback('s', 'label'), { code: 'NOT_CONFIGURED' });
  for (const workspaceRoot of [undefined, parent]) {
    const mismatched = new CheckpointManager(storage, { stateDir, snapshotter, ...(workspaceRoot && { workspaceRoot }) });
    await assert.rejects(mismatched.preview('s', 'label'), { code: 'CONFLICT' });
  }
  await link(file, join(parent, 'linked'));
  const preview = await manager.preview('s', 'label');
  assert.equal(preview.previewId, undefined);
  assert.equal(preview.entries[0]?.action, 'conflict');
  assert.equal(await readFile(file, 'utf8'), 'original');
});

test('预览与回滚锁之间追加的事件不能被过时确认丢弃', async () => {
  const { parent, root, file, target, storage, snapshot } = await fixture();
  await writeFile(file, 'original');
  const manager = new CheckpointManager(storage, {
    stateDir: join(parent, 'state'), workspaceRoot: root,
    snapshotter: {
      name: snapshot.name, capture: async () => target('original'),
      restore: snapshot.restore.bind(snapshot), preview: snapshot.preview.bind(snapshot),
    },
  });
  await manager.snapshot('s', 'label');
  const preview = await manager.preview('s', 'label');
  assert.ok(preview.previewId);
  const event = { id: 'new', sessionId: 's', type: 'user' as const, payload: 'new', timestamp: 't1', seq: 1 };
  const load = storage.load.bind(storage);
  let intervened = false;
  const reader = vi.spyOn(storage, 'load').mockImplementation(async key => {
    const head = await load(key);
    if (key === 's' && !intervened) {
      intervened = true;
      await storage.save('s', [event]);
    }
    return head;
  });
  try {
    await assert.rejects(manager.rollback('s', 'label', preview.previewId), /会话在确认预览后变化/u);
  } finally { reader.mockRestore(); }
  assert.ok(intervened);
  assert.deepEqual(await storage.load('s'), [event]);
  assert.equal(await readFile(file, 'utf8'), 'original');
});

for (const phase of ['prepared', 'committed'] as const) {
  test(phase + ' 旧版纯事件日志只接受前后两份历史，第三份历史保留且日志可再恢复', async () => {
    const { path, storage, journal } = await fixture();
    const event = { id: 'first', sessionId: 's', type: 'user' as const, payload: 'before', timestamp: 't1', seq: 1 };
    const beforeEvents = [event];
    const afterEvents = [{ ...event, payload: 'after' }];
    const log = JSON.stringify({ version: 1, sessionId: 's', phase, beforeEvents, afterEvents });
    await writeFile(path, log);
    for (const third of [
      [...beforeEvents, { ...event, id: 'second', seq: 2 }],
      [{ ...event, payload: 'edited' }],
    ]) {
      await storage.save('s', third);
      await assert.rejects(journal.recover('s'), { code: 'CONFLICT' });
      assert.deepEqual(await storage.load('s'), third);
      assert.equal(await readFile(path, 'utf8'), log);
    }
    await storage.save('s', phase === 'prepared' ? afterEvents : beforeEvents);
    await journal.recover('s');
    assert.deepEqual(await storage.load('s'), phase === 'prepared' ? beforeEvents : afterEvents);
    await assert.rejects(readFile(path), { code: 'ENOENT' });
  });

  test(phase + ' 补偿拒绝用户追加、修改、删除。连续恢复仍保留日志及当前内容', async () => {
    for (const [before, after, edit] of [
      [null, 'target', 'editor-created'], ['before', 'after', 'editor-after-interruption'],
      ['before', 'after', null], ['before', null, 'editor-created'],
    ] as const) {
      const { path, file, target, journal, interrupted } = await fixture();
      if (before !== null) await writeFile(file, before);
      await interrupted(target(after), phase);
      if (edit !== null) await writeFile(file, edit);
      else await unlink(file);
      const pending = await readFile(path);
      for (let retry = 0; retry < 2; retry++) {
        await assert.rejects(journal.recover('s'), { code: 'CONFLICT' });
        assert.deepEqual(await readFile(path), pending);
        if (edit !== null) assert.equal(await readFile(file, 'utf8'), edit);
        else await assert.rejects(readFile(file), { code: 'ENOENT' });
      }
    }
  });

  test(phase + ' 已写入一半时，整批预检后只补齐对应一侧，可重复恢复', async () => {
    const { root, path, file, journal, interrupted } = await fixture();
    const second = join(root, 'other.txt');
    await writeFile(file, 'before');
    await writeFile(second, 'before');
    await interrupted({ root, entries: [
      { relPath: 'sample.txt', content: 'after' }, { relPath: 'other.txt', content: 'after' },
    ] }, phase);
    await writeFile(file, phase === 'prepared' ? 'after' : 'before');
    await writeFile(second, 'editor');
    await assert.rejects(journal.recover('s'), { code: 'CONFLICT' });
    assert.equal(await readFile(file, 'utf8'), phase === 'prepared' ? 'after' : 'before');
    await writeFile(second, phase === 'prepared' ? 'before' : 'after');
    await journal.recover('s');
    await journal.recover('s');
    for (const name of [file, second]) assert.equal(await readFile(name, 'utf8'), phase === 'prepared' ? 'before' : 'after');
    await assert.rejects(readFile(path), { code: 'ENOENT' });
  });
}

test('预览绑定文件内容与暂存区，跨管理器在同一存储作用域消费，陈旧预览不能写入', async () => {
  const { parent, root, file, storage, snapshot, target } = await fixture();
  const git = join(root, '.git');
  await mkdir(git);
  await writeFile(join(git, 'index'), 'index1');
  const create = () => new CheckpointManager(storage, {
    stateDir: join(parent, 'state'), workspaceRoot: root,
    snapshotter: {
      name: snapshot.name, capture: async () => target('checkpoint'),
      restore: snapshot.restore.bind(snapshot), preview: snapshot.preview.bind(snapshot),
    },
  });
  await create().snapshot('s', 'label');
  await writeFile(file, 'before');
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  await storage.save('s', [{ id: 'write', sessionId: 's', type: 'turn_verification', timestamp: 't1', seq: 1,
    payload: { schemaVersion: 1, changes: [{ path: 'sample.txt', before: digest('checkpoint'), after: digest('before') }] } }]);
  const view = await create().preview('s', 'label');
  assert.deepEqual(view.entries, [{ path: 'sample.txt', action: 'would-write' }]);
  await writeFile(file, 'editor-since-preview');
  await assert.rejects(create().rollback('s', 'label', view.previewId), { code: 'CONFLICT' });
  assert.equal(await readFile(file, 'utf8'), 'editor-since-preview');
  const conflict = await create().preview('s', 'label');
  assert.equal(conflict.entries[0]?.action, 'conflict');
  await assert.rejects(create().rollback('s', 'label', conflict.previewId), { code: 'CONFLICT' });
  assert.equal(await readFile(file, 'utf8'), 'editor-since-preview');
  await writeFile(file, 'before');
  const prior = await create().preview('s', 'label');
  await writeFile(join(git, 'index'), 'index2');
  await assert.rejects(create().rollback('s', 'label', prior.previewId), { code: 'CONFLICT' });
  await writeFile(join(git, 'index'), 'index1');
  const approved = await create().preview('s', 'label');
  await create().rollback('s', 'label', approved.previewId);
  assert.equal(await readFile(file, 'utf8'), 'checkpoint');
});

test('恢复拒绝链接替换、同字节硬链接、未知暂存区与越界目标，日志不被清除', async () => {
  const { parent, root, path, file, target, journal, interrupted } = await fixture();
  const outside = join(parent, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'sample.txt'), 'after');
  await writeFile(file, 'before');
  await interrupted(target('after'), 'prepared');
  const bytes = await readFile(path);
  await unlink(file);
  await link(join(outside, 'sample.txt'), file);
  await assert.rejects(journal.recover('s'), { code: 'CONFLICT' });
  await unlink(file);
  await symlink(outside, file, 'junction');
  await assert.rejects(journal.recover('s'), { code: 'CONFLICT' });
  await unlink(file);
  await writeFile(file, 'after');
  await mkdir(join(root, '.git'));
  await writeFile(join(root, '.git', 'index'), 'changed');
  await assert.rejects(journal.recover('s'), { code: 'CONFLICT' });
  assert.deepEqual(await readFile(path), bytes);
  assert.equal(await readFile(join(outside, 'sample.txt'), 'utf8'), 'after');
  assert.equal(await readFile(file, 'utf8'), 'after');
});

test('低层显式恢复拒绝陈旧预览与无预览直接覆盖，目标无变动则可空操作', async () => {
  const { path, root, snapshot, target, file, journal } = await fixture();
  const image = target('checkpoint');
  await writeFile(file, 'before-restore');
  assert.deepEqual(await snapshot.preview(root, image), [{ path: 'sample.txt', action: 'would-write' }]);
  await writeFile(file, 'editor-since-preview');
  await assert.rejects(journal.apply('s', [], image), { code: 'CONFLICT' });
  for (const adapter of [snapshot, new GitWorkspaceSnapshot()]) {
    for (const input of [image, structuredClone(image), { ...image }, image]) {
      await assert.rejects(adapter.restore(root, input), { code: 'CONFLICT' });
    }
  }
  assert.equal(await readFile(file, 'utf8'), 'editor-since-preview');
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  await journal.apply('s', [], target('editor-since-preview'));
  await snapshot.restore(root, target('editor-since-preview'));
  assert.equal(await readFile(file, 'utf8'), 'editor-since-preview');
  const copy = structuredClone(image);
  await snapshot.preview(root, copy);
  await snapshot.restore(root, copy);
  assert.equal(await readFile(file, 'utf8'), 'checkpoint');
  await writeFile(file, 'editor-after-restore');
  await assert.rejects(snapshot.restore(root, copy), { code: 'CONFLICT' });
  assert.equal(await readFile(file, 'utf8'), 'editor-after-restore');
});

test('写入前的最后一次检查仍能发现用户修改，保留未完成事务', async () => {
  const { path, root, snapshot, file, journal, target, interrupted, storage } = await fixture();
  await writeFile(file, 'before');
  await interrupted(target('after'), 'prepared');
  await writeFile(file, 'after');
  const delayed = new CheckpointRollbackJournal(path, storage, {
    name: snapshot.name, capture: workspace => snapshot.capture(workspace),
    restore: async (workspace, image, expected) => {
      await writeFile(file, 'editor-at-last-step');
      await snapshot.restore(workspace, image, expected);
    },
  }, root);
  await assert.rejects(delayed.recover('s'), { code: 'CONFLICT' });
  await assert.rejects(journal.recover('s'), { code: 'CONFLICT' });
  assert.equal(await readFile(file, 'utf8'), 'editor-at-last-step');
  assert.equal(JSON.parse(await readFile(path, 'utf8')).phase, 'prepared');
});

test('超限现值不进入前像，异常日志位置不写入其他目录', async () => {
  const { parent, root, file, path, target, journal, snapshot, storage } = await fixture();
  await writeFile(file, Buffer.alloc(GitWorkspaceSnapshot.DEFAULT_MAX_FILE_BYTES + 1));
  await assert.rejects(journal.apply('s', [], target('replacement')), { code: 'LIMIT_EXCEEDED' });
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  const outside = join(parent, 'private');
  const linked = join(root, 'linked');
  await mkdir(outside);
  await symlink(outside, linked, 'junction');
  const redirected = new CheckpointRollbackJournal(join(linked, 'journal'), storage, snapshot, root);
  await assert.rejects(redirected.apply('s', [], undefined), { code: 'CONFLICT' });
  await assert.rejects(readFile(join(outside, 'journal')), { code: 'ENOENT' });
});
