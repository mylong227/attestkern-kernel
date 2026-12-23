/**
 * 回溯深度判据（R11/B3）：checkpoint 注入 `WorkspaceSnapshotPort` 后，**快照覆盖到的文件**
 * 会与事件流一起回滚；快照时干净的文件、快照后新建的文件**不在快照内**（诚实边界，见第三条）。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { GitWorkspaceSnapshot } from '../../src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { CheckpointManager } from '../../src/kernel/adapters/storage/checkpointManager.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

/** 跑一条 git 命令（固定身份/禁签名/禁 hooks，避免依赖全局配置）。 */
const git = (cwd: string, args: readonly string[]): void => {
  execFileSync(
    'git',
    ['-c', 'user.email=test@attestkern.local', '-c', 'user.name=attestkern-test', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      },
    },
  );
};

/** git 不可用（极简环境）时跳过依赖 git 的判据，而不是红。 */
const gitAvailable = ((): boolean => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** 造一个临时 git 仓库 + 基线提交。 */
const repo = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-ckpt-fs-'));
  git(root, ['init', '-q']);
  writeFileSync(join(root, 'a.txt'), 'base', 'utf8');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '--no-verify', '-m', 'base']);
  return root;
};

// 条件跳过：本机无 git 时无法构造检查点快照。
test.skipIf(!gitAvailable)('快照内文件：回滚恢复内容（与事件回滚同一次操作）', async () => {
  const root = repo();
  const stateDir = mkdtempSync(join(tmpdir(), 'attestkern-ckpt-state-'));
  try {
    const manager = new CheckpointManager(new MemoryStorage(), {
      workspaceRoot: root,
      snapshotter: new GitWorkspaceSnapshot(),
      stateDir,
    });
    // 快照时 a.txt 相对 HEAD 已修改 ⇒ 进入文件快照。
    writeFileSync(join(root, 'a.txt'), 'snapshot-value', 'utf8');
    await manager.snapshot('s1', 'cp1');
    writeFileSync(join(root, 'a.txt'), 'corrupted-after-checkpoint', 'utf8');

    await manager.rollback('s1', 'cp1');
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'snapshot-value');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('无 snapshotter：只回滚事件，不改文件（诚实边界）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-ckpt-no-fs-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'attestkern-ckpt-state-'));
  try {
    writeFileSync(join(root, 'a.txt'), 'v1', 'utf8');
    const manager = new CheckpointManager(new MemoryStorage(), { workspaceRoot: root, stateDir });
    await manager.snapshot('s1', 'cp');
    writeFileSync(join(root, 'a.txt'), 'v2', 'utf8');
    await manager.rollback('s1', 'cp');
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'v2');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

// 条件跳过：本机无 git 时无法构造检查点快照。
test.skipIf(!gitAvailable)('快照外文件：快照时干净的文件、快照后新建的文件不恢复（已知边界）', async () => {
  const root = repo();
  const stateDir = mkdtempSync(join(tmpdir(), 'attestkern-ckpt-state-'));
  try {
    const manager = new CheckpointManager(new MemoryStorage(), {
      workspaceRoot: root,
      snapshotter: new GitWorkspaceSnapshot(),
      stateDir,
    });
    // 快照时 a.txt 干净（git status 为空）⇒ 不进入文件快照。
    await manager.snapshot('s1', 'clean');
    writeFileSync(join(root, 'a.txt'), 'changed-after-clean-snapshot', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'new-after-snapshot', 'utf8');

    await manager.rollback('s1', 'clean');
    assert.equal(
      readFileSync(join(root, 'a.txt'), 'utf8'),
      'changed-after-clean-snapshot',
      '快照时干净的文件不在快照内，回滚不覆盖（诚实边界）',
    );
    assert.equal(existsSync(join(root, 'b.txt')), true, '快照后新建的文件不在快照内');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('restore 失败：事件流不被写回（不产生半回滚）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-ckpt-fail-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'attestkern-ckpt-state-'));
  try {
    const storage = new MemoryStorage();
    let saves = 0;
    const originalSave = storage.save.bind(storage);
    storage.save = async (sessionId: string, events: readonly SessionEvent[]): Promise<void> => {
      saves += 1;
      await originalSave(sessionId, events);
    };
    const failingSnapshotter = {
      name: 'failing',
      capture: async (workspaceRoot: string) => ({ root: workspaceRoot, entries: [] }),
      restore: async (): Promise<void> => {
        throw new Error('restore boom');
      },
    };
    const manager = new CheckpointManager(storage, {
      workspaceRoot: root,
      snapshotter: failingSnapshotter as never,
      stateDir,
    });
    await manager.snapshot('s1', 'cp');
    saves = 0;
    await assert.rejects(manager.rollback('s1', 'cp'), /restore boom/u);
    assert.equal(saves, 0, '文件恢复失败时不得写回事件（避免对话已回滚、文件未恢复）');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

