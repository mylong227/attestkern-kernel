/**
 * 检查点数量必须有界（2026-11-10 内存审计回归）。
 *
 * 每个新 label 都在 storage 写一份**完整事件数组**（`checkpoint:<sid>:<label>`），label 由
 * 模型提供、数量不受语法白名单限制；`StoragePort` 没有 delete 通道 ⇒ 载荷无法回收。
 * 修复在入口 fail-closed：超过上限必须复用已有 label（同 label 语义本就是覆盖）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CheckpointManager } from '../../src/kernel/adapters/storage/checkpointManager.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';

test('第 51 个不同 label 被拒绝；复用已有 label 仍可覆盖', async () => {
  const storage = new MemoryStorage();
  const manager = new CheckpointManager(storage);
  for (let i = 0; i < CheckpointManager.MAX_LABELS_PER_SESSION; i += 1) {
    await manager.snapshot('sess-cap', `cp-${String(i)}`);
  }
  assert.equal((await manager.list('sess-cap')).length, CheckpointManager.MAX_LABELS_PER_SESSION);
  await assert.rejects(
    () => manager.snapshot('sess-cap', 'cp-overflow'),
    /检查点数量已达上限/u,
  );
  // 已有 label 的覆盖不受上限影响（这正是超限后的合法处置方式）。
  const replaced = await manager.snapshot('sess-cap', 'cp-0');
  assert.equal(replaced.label, 'cp-0');
  assert.equal((await manager.list('sess-cap')).length, CheckpointManager.MAX_LABELS_PER_SESSION);
});
