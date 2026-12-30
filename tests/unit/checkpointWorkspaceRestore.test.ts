/**
 * 回溯深度判据（R11/B3）：checkpoint 注入 `WorkspaceSnapshotPort` 后，**快照覆盖到的文件**
 * 会与事件流一起回滚；快照时干净的文件、快照后新建的文件**不在快照内**（诚实边界，见第三条）。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AttestKernel, AdapterCombinationGuard } from '../../src/embed.ts';
import { AutoApproval, PassthroughSandbox } from '../../src/index.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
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
    const storage = new MemoryStorage();
    const manager = new CheckpointManager(storage, {
      workspaceRoot: root,
      snapshotter: new GitWorkspaceSnapshot(),
      stateDir,
    });
    // 快照时 a.txt 相对 HEAD 已修改 ⇒ 进入文件快照。
    writeFileSync(join(root, 'a.txt'), 'snapshot-value', 'utf8');
    await manager.snapshot('s1', 'cp1');
    assert.deepEqual((await manager.preview('s1', 'cp1')).entries, [{ path: 'a.txt', action: 'keep' }]);
    writeFileSync(join(root, 'a.txt'), 'corrupted-after-checkpoint', 'utf8');

    const unowned = await manager.preview('s1', 'cp1');
    assert.deepEqual(unowned.entries, [{ path: 'a.txt', action: 'conflict' }]);
    await assert.rejects(manager.rollback('s1', 'cp1'), { code: 'CONFLICT' });
    const digest = (value: string) => createHash('sha256').update(value).digest('hex');
    await storage.save('s1', [{ id: 'change', sessionId: 's1', type: 'turn_verification', timestamp: 't1', seq: 1,
      payload: { schemaVersion: 1, changes: [{
        path: 'a.txt', before: digest('snapshot-value'), after: digest('corrupted-after-checkpoint'),
      }] } }]);
    const preview = await manager.preview('s1', 'cp1');
    assert.equal(preview.automaticRestore, false);
    assert.equal(preview.coverage, 'partial');
    assert.deepEqual(preview.entries, [{ path: 'a.txt', action: 'would-write' }]);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'corrupted-after-checkpoint');
    assert.equal(JSON.stringify(preview).includes('snapshot-value'), false);
    assert.ok(preview.previewId);
    await manager.rollback('s1', 'cp1', preview.previewId);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'snapshot-value');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

for (const mode of ['tracked', 'bom', 'relative', 'user-backup', 'edited-backup', 'ignored-error', 'unknown']) {
  // 条件跳过：缺少 git 时无法初始化基线提交。
  test.skipIf(!gitAvailable)('联合回退核对 SDK 真实写入、备份和异常范围 ' + mode, async () => {
    const root = repo();
    const stateDir = mkdtempSync(join(tmpdir(), 'cp-ownership-'));
    const file = mode === 'ignored-error' ? 'generated.log' : 'a.txt';
    const backup = join(root, 'a.txt.bak');
    try {
      const bom = mode === 'bom' ? '\ufeff' : '';
      if (bom) {
        writeFileSync(join(root, file), bom + 'base');
        git(root, ['add', file]);
        git(root, ['commit', '-q', '--no-verify', '-m', 'BOM']);
      }
      if (mode === 'user-backup') writeFileSync(backup, 'mine');
      writeFileSync(join(root, '.git/info/exclude'), 'generated.log\n');
      const storage = new JsonlStorage(join(stateDir, 'store'));
      const manager = new CheckpointManager(storage, { workspaceRoot: root, snapshotter: new GitWorkspaceSnapshot(), stateDir });
      await manager.snapshot('s', 'base');
      if (mode === 'unknown') {
        await storage.save('s', [{ id: 'unknown', sessionId: 's', type: 'turn_verification', timestamp: 't', seq: 1,
          payload: { schemaVersion: 1, phase: 'exception', changes: null } }]);
        const preview = await manager.preview('s', 'base');
        assert.equal(preview.coverage, 'unavailable');
        assert.equal(preview.previewId, undefined);
        await assert.rejects(manager.rollback('s', 'base'), { code: 'CONFLICT' });
        assert.equal((await storage.load('s')).length, 1);
        return;
      }
      let wrote = false;
      const kernel = await AttestKernel.create({
        workspaceRoot: root, storage, receipts: false, telemetry: false, workbench: false, maxSteps: 4,
        approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
        riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
        model: { name: 'write-fixture', generate: async request => {
          if (request.role === 'reviewer') return { text: '{"findings":[]}' };
          if (wrote) {
            if (mode === 'ignored-error') throw new Error('interrupted-after-write');
            return { text: file + ':1' };
          }
          wrote = true;
          return { toolCalls: [{ name: 'write_file', id: 'write', arguments: { path: mode === 'relative' ? '.' + (process.platform === 'win32' ? '\\' : '/') + file : file, content: 'agent' } }] };
        } },
      });
      try {
        const task = kernel.runTask('update file', undefined, undefined, 's');
        if (mode === 'ignored-error') await assert.rejects(task, /interrupted-after-write/u);
        else await task;
      } finally {
        await kernel.close();
      }
      assert.equal(readFileSync(join(root, file), 'utf8'), bom + 'agent');
      if (bom) assert.equal(readFileSync(backup, 'utf8'), bom + 'base');
      if (mode === 'edited-backup') writeFileSync(backup, 'edited');
      const preview = await manager.preview('s', 'base');
      if (mode === 'ignored-error' || mode === 'edited-backup') {
        const history = await storage.load('s');
        assert.ok(history.length);
        assert.equal(preview.previewId, undefined);
        assert.ok(preview.entries.some(item => item.action === 'conflict'
          && item.path === (mode === 'edited-backup' ? 'a.txt.bak' : file)));
        await assert.rejects(manager.rollback('s', 'base'), { code: 'CONFLICT' });
        assert.deepEqual(await storage.load('s'), history);
        assert.equal(readFileSync(join(root, file), 'utf8'), 'agent');
        if (mode === 'edited-backup') assert.equal(readFileSync(backup, 'utf8'), 'edited');
        return;
      }
      assert.ok(preview.previewId);
      await manager.rollback('s', 'base', preview.previewId);
      assert.deepEqual(await storage.load('s'), []);
      assert.equal(readFileSync(join(root, file), 'utf8'), bom + 'base');
      if (mode === 'user-backup') assert.equal(readFileSync(backup, 'utf8'), 'mine');
      else assert.equal(existsSync(backup), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
}

// 条件跳过：缺少 git 时无法初始化基线提交。
test.skipIf(!gitAvailable)('干净检查点还原已跟踪文件及新建文件，拒绝用户夹写和过期确认', async () => {
  const root = repo();
  const stateDir = mkdtempSync(join(tmpdir(), 'cp-clean-'));
  try {
    const storage = new MemoryStorage();
    const manager = new CheckpointManager(storage, { workspaceRoot: root, snapshotter: new GitWorkspaceSnapshot(), stateDir });
    await manager.snapshot('s', 'base');
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    const changes = [
      { path: 'a.txt', before: hash('base'), after: hash('edited') },
      { path: 'new.txt', before: null, after: hash('new') },
    ];
    await storage.save('s', [{ sessionId: 's', type: 'turn_verification', timestamp: 't1', seq: 1, id: 'turn1',
      payload: { schemaVersion: 1, phase: 'returned', turnId: 'turn1', changes } }]);
    writeFileSync(join(root, 'a.txt'), 'edited');
    writeFileSync(join(root, 'new.txt'), 'new');
    const first = await manager.preview('s', 'base');
    assert.ok(first.previewId);
    writeFileSync(join(root, 'new.txt'), 'manual');
    await assert.rejects(manager.rollback('s', 'base', first.previewId), { code: 'CONFLICT' });
    assert.equal(readFileSync(join(root, 'new.txt'), 'utf8'), 'manual');
    assert.equal((await storage.load('s')).length, 1);
    assert.equal((await manager.preview('s', 'base')).previewId, undefined);
    writeFileSync(join(root, 'new.txt'), 'new');
    const next = await manager.preview('s', 'base');
    assert.ok(next.previewId);
    await manager.rollback('s', 'base', next.previewId);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'base');
    assert.equal(existsSync(join(root, 'new.txt')), false);
    assert.equal((await storage.load('s')).length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

for (const kind of ['skipped', 'ignored']) {
  // 条件跳过：无 git 时无法验证忽略路径与快照边界。
  test.skipIf(!gitAvailable)('快照缺少前像时禁止单独截断历史 ' + kind, async () => {
    const root = repo();
    const stateDir = mkdtempSync(join(tmpdir(), 'cp-gap-'));
    try {
      const storage = new MemoryStorage();
      const manager = new CheckpointManager(storage, { workspaceRoot: root, stateDir,
        snapshotter: new GitWorkspaceSnapshot({ maxFileBytes: 3 }) });
      if (kind === 'ignored') writeFileSync(join(root, '.git/info/exclude'), 'x.log\n');
      else writeFileSync(join(root, 'x.log'), 'draft');
      await manager.snapshot('s', 'base');
      writeFileSync(join(root, 'x.log'), 'edit');
      await storage.save('s', [{ id: 'turn', sessionId: 's', type: 'turn_verification', timestamp: 't',
        payload: { schemaVersion: 1, turnId: 'turn', phase: 'returned', changes: [{
          path: 'x.log', before: null, after: createHash('sha256').update('edit').digest('hex'),
        }] } }]);
      assert.equal((await manager.preview('s', 'base')).previewId, undefined);
      await assert.rejects(manager.rollback('s', 'base'), { code: 'CONFLICT' });
      assert.equal((await storage.load('s')).length, 1);
      assert.equal(readFileSync(join(root, 'x.log'), 'utf8'), 'edit');
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
}

test('磁盘提交后内存回退失败，恢复日志保留至内存成功同步', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'cp-rewind-'));
  try {
    const storage = new MemoryStorage();
    let calls = 0;
    const manager = new CheckpointManager(storage, { stateDir, rewind: {
      rewind: async () => { if (++calls === 1) throw new Error('offline'); return true; },
    } });
    await manager.snapshot('s', 'base');
    await storage.save('s', [{ id: 'u', type: 'user', sessionId: 's', timestamp: 't', payload: {} }]);
    await assert.rejects(manager.rollback('s', 'base'), /offline/u);
    assert.equal((await storage.load('s')).length, 0);
    assert.ok((await manager.preview('s', 'base')).pendingRecovery);
    await manager.recover('s');
    await manager.recover('s');
    assert.equal(calls, 2);
    assert.equal((await manager.preview('s', 'base')).pendingRecovery, false);
  } finally {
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
test.skipIf(!gitAvailable)('快照后修改和新增的无归属文件不能和会话一起静默回退', async () => {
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
    const preview = await manager.preview('s1', 'clean');
    assert.equal(preview.coverage, 'partial');
    assert.equal(preview.automaticRestore, false);
    assert.deepEqual(preview.entries, [{ path: 'a.txt', action: 'conflict' }, { path: 'b.txt', action: 'conflict' }]);
    await assert.rejects(manager.rollback('s1', 'clean'), { code: 'CONFLICT' });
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

