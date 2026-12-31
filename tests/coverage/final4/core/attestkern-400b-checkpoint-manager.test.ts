/**
 * 覆盖补收口（批次 400b）：`core/checkpointManager.ts` 残余分支。
 *
 * 基线（rows11）：2 语句 / 10 分支。补的是：stateDir 缺省（回落 workspaceRoot）、
 * 落盘路径越界（fail-closed）、同时间戳检查点的升/降序稳定排序、以及文件快照
 * 按个数淘汰。`shift()` 空值与 sizes 缺项按循环/建表不变量删除兜底。
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, vi } from 'vitest';

import type { WorkspaceSnapshotPort } from '../../../../src/contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { CheckpointManager } from '../../../../src/kernel/adapters/storage/checkpointManager.ts';

const snapshotterOf = (): WorkspaceSnapshotPort => ({
  name: 'cov-400b-snapshot',
  capture: async (root): Promise<{ root: string; entries: [] }> => ({ root, entries: [] }),
  restore: async (): Promise<void> => undefined,
});

test('stateDir 缺省 ⇒ 回落到 workspaceRoot/.attestkern-checkpoints', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-400b-ckpt-ws-'));
  try {
    const manager = new CheckpointManager(new MemoryStorage(), {
      snapshotter: snapshotterOf(),
      workspaceRoot: workspace,
    });
    const meta = await manager.snapshot('sess-400b', 'ck-fallback');
    assert.equal(meta.hasFileSnapshot, true);
    const root = join(workspace, '.attestkern-checkpoints');
    const scopes = readdirSync(root);
    assert.equal(scopes.length, 1);
    assert.ok(existsSync(join(root, scopes[0]!, 'sess-400b', 'ck-fallback.files.json')));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('落盘路径越界 ⇒ 文件快照降级为纯事件检查点（不抛出、不写越界文件）', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-400b-ckpt-escape-'));
  try {
    const manager = new CheckpointManager(new MemoryStorage(), {
      snapshotter: snapshotterOf(),
      workspaceRoot: workspace,
      stateDir: resolve('/'),
    });
    const meta = await manager.snapshot('sess-400b', 'ck-escape');
    assert.equal(meta.hasFileSnapshot, false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('workspaceRoot 也缺省 ⇒ 回滚日志路径回落到 process.cwd()', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-400b-ckpt-cwd-'));
  const previousCwd = process.cwd();
  process.chdir(dir);
  try {
    const manager = new CheckpointManager(new MemoryStorage());
    await manager.recover('sess-400b');
    assert.equal(existsSync(join(dir, '.attestkern-checkpoints')), false, '无日志时不得创建目录');
  } finally {
    process.chdir(previousCwd);
    await rm(dir, { recursive: true, force: true });
  }
});

test('时间戳交错时列表按时间排序，默认回滚按发布顺序，显式标签仍可选时间最大的项', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'attestkern-400b-ckpt-same-ts-'));
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  try {
    const manager = new CheckpointManager(new MemoryStorage(), {
      snapshotter: snapshotterOf(),
      workspaceRoot: stateDir,
      stateDir,
    });
    await manager.snapshot('sess-400b', 'ck-a');
    await manager.snapshot('sess-400b', 'ck-b');
    assert.equal((await manager.list('sess-400b')).length, 2);
    // 交错时间戳：制造足够多的 a<b / a>b 比较，覆盖比较器两侧。
    vi.setSystemTime(new Date('2026-01-01T00:00:03.000Z'));
    await manager.snapshot('sess-400b', 'ck-c');
    vi.setSystemTime(new Date('2026-01-01T00:00:01.000Z'));
    await manager.snapshot('sess-400b', 'ck-d');
    vi.setSystemTime(new Date('2026-01-01T00:00:02.000Z'));
    await manager.snapshot('sess-400b', 'ck-e');
    assert.deepEqual(
      (await manager.list('sess-400b')).map((meta) => meta.label),
      ['ck-a', 'ck-b', 'ck-d', 'ck-e', 'ck-c'],
    );
    vi.useRealTimers();
    // ck-c 显示时间最大，ck-e 才是时钟回拨后真正最后发布的检查点。
    assert.equal((await manager.preview('sess-400b')).label, 'ck-e');
    assert.equal((await manager.rollback('sess-400b')).label, 'ck-e');
    const target = await manager.rollback('sess-400b', 'ck-c');
    assert.equal(target.label, 'ck-c');
  } finally {
    vi.useRealTimers();
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('递增时间戳两点：rollback 取最新（降序比较器两侧）', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'attestkern-400b-ckpt-order-'));
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-02-01T00:00:00.000Z'));
  try {
    const manager = new CheckpointManager(new MemoryStorage(), {
      snapshotter: snapshotterOf(),
      workspaceRoot: stateDir,
      stateDir,
    });
    await manager.snapshot('sess-order', 'first');
    vi.setSystemTime(new Date('2026-02-01T00:00:05.000Z'));
    await manager.snapshot('sess-order', 'second');
    vi.useRealTimers();
    assert.equal((await manager.rollback('sess-order')).label, 'second');
  } finally {
    vi.useRealTimers();
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('文件快照超个数上限 ⇒ 淘汰最旧并保留最新', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'attestkern-400b-ckpt-prune-'));
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  try {
    const manager = new CheckpointManager(new MemoryStorage(), {
      snapshotter: snapshotterOf(),
      workspaceRoot: stateDir,
      stateDir,
      maxFileSnapshots: 1,
    });
    await manager.snapshot('sess-400b', 'ck-first');
    await manager.snapshot('sess-400b', 'ck-last');
    const listed = await manager.list('sess-400b');
    assert.deepEqual(listed.map((meta) => meta.label), ['ck-last']);
  } finally {
    vi.useRealTimers();
    await rm(stateDir, { recursive: true, force: true });
  }
});
