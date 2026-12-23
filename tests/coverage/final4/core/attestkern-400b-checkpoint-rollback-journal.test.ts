/**
 * 覆盖补收口（批次 400b）：`core/checkpointRollbackJournal.ts` 残余分支。
 *
 * 基线（rows11）：0 语句 / 8 分支。补的是：两处「锁被占用 ⇒ fail-closed」、root 缺省时
 * 回落到快照 root、快照链接越界 / 非 ENOENT 读取错误、恢复侧非 Error 原始错误的聚合、
 * 日志超过读取上限。
 */
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'vitest';

import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { FileSnapshot } from '../../../../src/contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { WorkspaceSnapshotPort } from '../../../../src/contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import { CheckpointRollbackJournal } from '../../../../src/kernel/adapters/storage/checkpointRollbackJournal.ts';
import { AsyncFileLock } from '../../../../src/kernel/util/concurrency/asyncFileLock.ts';

/** 无会话锁的存储桩（走 journal 自己的文件锁）。 */
const plainStorage = (): StoragePort => ({
  name: 'cov-400b-plain',
  save: async (): Promise<void> => undefined,
  load: async () => [],
});

const snapshotterOf = (restore: WorkspaceSnapshotPort['restore']): WorkspaceSnapshotPort => ({
  name: 'cov-400b-snapshot',
  capture: async (): Promise<FileSnapshot> => ({ root: '.', entries: [] }),
  restore,
});

const stateOf = (sessionId: string): string =>
  JSON.stringify({
    version: 1,
    phase: 'prepared',
    sessionId,
    beforeEvents: [],
    afterEvents: [],
    beforeFiles: undefined,
    afterFiles: undefined,
  });

test('recover / apply：回滚锁被占用 ⇒ 拒绝并发执行', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-400b-journal-lock-'));
  const journalPath = join(dir, 'rollback.json');
  await writeFile(journalPath, stateOf('sess-lock'), 'utf8');
  const journal = new CheckpointRollbackJournal(journalPath, plainStorage(), undefined, dir);
  const held = new AsyncFileLock(journalPath);
  assert.equal(await held.acquire(), true, '测试必须先拿到同名锁');
  try {
    await assert.rejects(journal.recover('sess-lock'), /检查点回滚正在执行/u);
    await assert.rejects(journal.apply('sess-lock', [], undefined), /检查点回滚正在执行/u);
  } finally {
    held.release();
    await rm(dir, { recursive: true, force: true });
  }
});

test('apply：构造函数缺省 root 时，捕获与恢复都回落到快照自带 root', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-400b-journal-root-'));
  try {
    const root = await realpath(dir);
    const restored: Array<{ root: string; entries: number }> = [];
    const journal = new CheckpointRollbackJournal(
      join(dir, 'rollback.json'),
      plainStorage(),
      snapshotterOf(async (targetRoot, files): Promise<void> => {
        restored.push({ root: targetRoot, entries: files.entries.length });
      }),
      undefined,
    );
    await journal.apply('sess-root', [], { root, entries: [] });
    assert.deepEqual(restored, [{ root, entries: 0 }]);
    const state = await realpath(join(dir, 'rollback.json')).catch(() => undefined);
    assert.equal(state, undefined, '成功路径必须删除临时日志');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('apply：快照链接越界（realpath 出根）按非 ENOENT 错误拒绝', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-400b-journal-link-'));
  const outside = await mkdtemp(join(tmpdir(), 'attestkern-400b-journal-outside-'));
  try {
    const root = await realpath(dir);
    const linkPath = join(root, 'escape-link');
    await symlink(await realpath(outside), linkPath, 'junction');
    const journal = new CheckpointRollbackJournal(
      join(dir, 'rollback.json'),
      plainStorage(),
      snapshotterOf(async (): Promise<void> => undefined),
      root,
    );
    await assert.rejects(
      journal.apply('sess-link', [], {
        root,
        entries: [{ relPath: 'escape-link', content: null }],
      }),
      /链接越界/u,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('apply：恢复抛非 Error 时聚合错误用 String 收口', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-400b-journal-non-error-'));
  try {
    const root = await realpath(dir);
    const journal = new CheckpointRollbackJournal(
      join(dir, 'rollback.json'),
      plainStorage(),
      snapshotterOf(async (): Promise<void> => {
        throw '非 Error 的恢复失败';
      }),
      root,
    );
    await assert.rejects(
      journal.apply('sess-non-error', [], { root, entries: [] }),
      (error: unknown): boolean =>
        error instanceof AggregateError && /非 Error 的恢复失败/u.test(error.message),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('recover：日志文件超过读取上限即拒绝（不整份读入）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-400b-journal-size-'));
  const journalPath = join(dir, 'rollback.json');
  try {
    await writeFile(journalPath, stateOf('sess-size'), 'utf8');
    const journal = new CheckpointRollbackJournal(journalPath, plainStorage(), undefined, dir, 8);
    await assert.rejects(journal.recover('sess-size'), /读取上限/u);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
