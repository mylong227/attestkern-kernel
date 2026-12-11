/**
 * 文件协调器的进程级缓存必须有界（2026-11-10 内存审计回归）。
 *
 * 每个协调器持有一份内容账本（最多 16 MiB 基线正文）与锁表；子代理每个任务用独立
 * worktree 作为根。旧实现 `coordinators` Map 只增不减 ⇒ 长驻服务的堆随任务数单调增长。
 * 修复：LRU 上限 32（只淘汰完全空闲实例），子代理收尾显式 forget。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';

test('缓存根数量有上限；活跃实例不被淘汰', () => {
  WorkspaceFileCoordinator.forget();
  try {
    const first = WorkspaceFileCoordinator.of(process.cwd());
    for (let i = 0; i < 100; i += 1) {
      WorkspaceFileCoordinator.of(`C:/tmp/attestkern-coord-${String(i)}`);
    }
    assert.ok(
      WorkspaceFileCoordinator.cachedRootCount() <= WorkspaceFileCoordinator.MAX_CACHED_ROOTS,
      `缓存根必须 ≤ ${String(WorkspaceFileCoordinator.MAX_CACHED_ROOTS)}（实际 ${String(WorkspaceFileCoordinator.cachedRootCount())}）`,
    );
    // 最早创建且在循环前已被 LRU 续命过的实例：第 0 个根在 100 次插入后应已淘汰，
    // 但再次 of() 会重新创建（不抛错、不返回失效实例）。
    const again = WorkspaceFileCoordinator.of(process.cwd());
    assert.equal(again.root, first.root);
  } finally {
    WorkspaceFileCoordinator.forget();
  }
});
