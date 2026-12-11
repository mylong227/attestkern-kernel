/**
 * 覆盖率补测：`WorktreeOps`（git worktree 隔离 / 目录拷贝降级 / 改动采集与落盘）。
 *
 * git 是外部进程：这里用本地临时仓库（`attestkern-cov-c-` 前缀）当 fake，不联网；git 不可用的
 * 环境自动跳过依赖 git 的判据。
 */
import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { WorktreeOps } from '../../../../src/kernel/subagent/worktreeOps.ts';

/** 跑一条 git 命令（固定身份/禁签名/禁 hooks）。 */
const git = (cwd: string, args: readonly string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.email=test@attestkern.local',
      '-c',
      'user.name=attestkern-test',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      },
    },
  );

/** git 不可用时跳过依赖它的判据。 */
const gitAvailable = ((): boolean => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** 造临时根目录（本地 fake，不用网络）。 */
const tempRoot = (): string => mkdtempSync(join(tmpdir(), 'attestkern-cov-c-wt-'));

/** 造带基线提交的临时 git 仓库。 */
const gitRepo = (): string => {
  const root = tempRoot();
  git(root, ['init', '-q']);
  writeFileSync(join(root, 'base.txt'), 'base', 'utf8');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '--no-verify', '-m', 'base']);
  return root;
};

/** 延迟。 */
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('sanitizeName：只保留字母数字与 . _ -', () => {
  assert.equal(WorktreeOps.sanitizeName('feat/abc def@1'), 'feat-abc-def-1');
  assert.equal(WorktreeOps.sanitizeName('a.b_c-d'), 'a.b_c-d');
  assert.equal(WorktreeOps.sanitizeName('中文'), '--');
});

test('withWorktreeLock：同一 repoRoot 串行，抛错也释放锁', async () => {
  const root = tempRoot();
  try {
    const order: string[] = [];
    const first = WorktreeOps.withWorktreeLock(root, async () => {
      order.push('a-start');
      await delay(30);
      order.push('a-end');
    });
    const second = WorktreeOps.withWorktreeLock(root, async () => {
      order.push('b-start');
    });
    await Promise.all([first, second]);
    assert.deepEqual(order, ['a-start', 'a-end', 'b-start']);

    await assert.rejects(
      WorktreeOps.withWorktreeLock(root, async () => {
        throw new Error('boom');
      }),
      /boom/u,
    );
    assert.equal(await WorktreeOps.withWorktreeLock(root, async () => 'ok'), 'ok');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('createWorktreeUnsafe：非 git 目录降级为目录拷贝（排除运行期目录）', async () => {
  const root = tempRoot();
  try {
    writeFileSync(join(root, 'keep.txt'), 'keep', 'utf8');
    for (const excluded of ['.git', 'node_modules', 'dist', '.attestkern-worktrees', '.attestkern-storage']) {
      mkdirSync(join(root, excluded), { recursive: true });
      writeFileSync(join(root, excluded, 'marker'), 'x', 'utf8');
    }
    mkdirSync(join(root, '.github'), { recursive: true });
    writeFileSync(join(root, '.github', 'workflow.yml'), 'on: push', 'utf8');

    const worktree = await WorktreeOps.createWorktreeUnsafe(root, 'agent/one');
    try {
      assert.equal(worktree.isolated, 'copy');
      assert.ok(worktree.path.startsWith(tmpdir()));
      assert.equal(readFileSync(join(worktree.path, 'keep.txt'), 'utf8'), 'keep');
      assert.equal(readFileSync(join(worktree.path, '.github', 'workflow.yml'), 'utf8'), 'on: push');
      for (const excluded of ['.git', 'node_modules', 'dist', '.attestkern-worktrees', '.attestkern-storage']) {
        assert.equal(existsSync(join(worktree.path, excluded)), false, excluded);
      }
    } finally {
      await worktree.cleanup();
    }
    assert.equal(existsSync(worktree.path), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([undefined, 'shutdown'] as const)('createWorktreeUnsafe：已取消信号不启动 git，保留原因 %s 且可立即清理', async (reason) => {
  const root = tempRoot();
  let spawned = 0;
  const hook = createHook({ init: (_id, type) => { if (type === 'PROCESSWRAP') spawned += 1; } });
  try {
    const controller = new AbortController();
    controller.abort(reason);
    hook.enable();
    await assert.rejects(
      () => WorktreeOps.createWorktreeUnsafe(root, 'cancelled', controller.signal),
      { name: 'CancelledError', reason: reason ?? 'user' },
    );
    assert.equal(spawned, 0, '已取消的请求不能创建子进程');
  } finally {
    hook.disable();
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!gitAvailable)('createWorktree：真实 git worktree 成功路径与幂等清理', async () => {
  const root = gitRepo();
  try {
    const worktree = await WorktreeOps.createWorktree(root, 'sub one');
    assert.equal(worktree.isolated, 'worktree');
    assert.equal(worktree.path, join(root, '.attestkern-worktrees', 'sub-one'));
    assert.equal(existsSync(join(worktree.path, 'base.txt')), true);
    assert.match(git(root, ['branch', '--list', 'attestkern-sub-sub-one']), /attestkern-sub-sub-one/u);

    await worktree.cleanup();
    assert.equal(existsSync(worktree.path), false);
    assert.equal(git(root, ['branch', '--list', 'attestkern-sub-sub-one']).trim(), '');

    // 二次清理：worktree/branch 都不在 ⇒ 两个失败分支各自记 warn 而不抛。
    await worktree.cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!gitAvailable)('withWorktree：执行回调并保证清理；回调抛错也会清理', async () => {
  const root = gitRepo();
  try {
    let seen = '';
    const value = await WorktreeOps.withWorktree(root, 'ok-run', async (path) => {
      seen = path;
      writeFileSync(join(path, 'inside.txt'), 'x', 'utf8');
      return 42;
    });
    assert.equal(value, 42);
    assert.equal(existsSync(seen), false);

    let failing = '';
    await assert.rejects(
      WorktreeOps.withWorktree(root, 'fail-run', async (path) => {
        failing = path;
        throw new Error('callback boom');
      }),
      /callback boom/u,
    );
    assert.equal(existsSync(failing), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!gitAvailable)('collectChanges：无改动 → 空清单；未跟踪/修改文件进入清单与 patch', async () => {
  const root = gitRepo();
  try {
    assert.deepEqual(await WorktreeOps.collectChanges(root), {
      files: [],
      patch: '',
      truncated: false,
    });

    writeFileSync(join(root, 'base.txt'), 'changed', 'utf8');
    writeFileSync(join(root, 'new.txt'), 'brand new', 'utf8');
    mkdirSync(join(root, '.attestkern-storage'), { recursive: true });
    writeFileSync(join(root, '.attestkern-storage', 'session.jsonl'), '{}', 'utf8');
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'dep.js'), 'x', 'utf8');

    const changes = await WorktreeOps.collectChanges(root);
    assert.deepEqual([...changes.files].sort(), ['base.txt', 'new.txt']);
    assert.match(changes.patch, /new\.txt/u);
    assert.equal(changes.truncated, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!gitAvailable)('collectChanges：超过 4 MiB 的 patch 截断并标注', async () => {
  const root = gitRepo();
  try {
    const lines: string[] = [];
    for (let index = 0; index < 450_000; index += 1) {
      lines.push(`line-${String(index).padStart(7, '0')}`);
    }
    writeFileSync(join(root, 'huge.txt'), lines.join('\n'), 'utf8');
    const changes = await WorktreeOps.collectChanges(root);
    assert.deepEqual(changes.files, ['huge.txt']);
    assert.equal(changes.truncated, true);
    assert.equal(Buffer.byteLength(changes.patch, 'utf8'), 4 * 1024 * 1024);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!gitAvailable)('collectChanges：git diff 失败（无 HEAD）→ 保留文件清单并标记截断', async () => {
  const root = tempRoot();
  try {
    git(root, ['init', '-q']);
    writeFileSync(join(root, 'untracked.txt'), 'x', 'utf8');
    const changes = await WorktreeOps.collectChanges(root);
    assert.deepEqual(changes.files, ['untracked.txt']);
    assert.equal(changes.patch, '');
    assert.equal(changes.truncated, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('persistChanges：写到工作区运行目录并回报相对路径/字节数（含截断说明）', async () => {
  const root = tempRoot();
  try {
    const plain = await WorktreeOps.persistChanges(root, 'sess/one', {
      files: ['a.txt'],
      patch: 'diff --git a/a.txt b/a.txt',
      truncated: false,
    });
    assert.equal(plain.relativePath, '.attestkern/subagent-patches/sess-one.patch');
    const plainBody = readFileSync(join(root, plain.relativePath), 'utf8');
    assert.equal(plainBody, 'diff --git a/a.txt b/a.txt\n');
    assert.equal(plain.bytes, Buffer.byteLength(plainBody, 'utf8'));

    const truncated = await WorktreeOps.persistChanges(root, 'sess2', {
      files: ['big.txt'],
      patch: 'partial',
      truncated: true,
    });
    const truncatedBody = readFileSync(join(root, truncated.relativePath), 'utf8');
    assert.match(truncatedBody, /^partial\n# \[attestkern\] patch 因超过上限被截断/u);
    assert.equal(truncated.bytes, Buffer.byteLength(truncatedBody, 'utf8'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
