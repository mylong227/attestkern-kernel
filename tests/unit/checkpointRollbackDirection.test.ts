/**
 * 检查点回滚的**方向**判据（2026-12-12 CR5）。
 *
 * `rewind` 只能向后截断。目标检查点晚于当前历史时，旧实现先把工作区文件与存档「前进」到
 * 该检查点、再由 rewind 抛错 ⇒ 盘/内存永久分叉，且回滚日志已删、无补偿手段。
 * 本判据钉住：方向检查发生在**提交之前**——拒绝时存储与回卷端口都不得被触碰。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { CheckpointManager } from '../../src/kernel/adapters/storage/checkpointManager.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import type { LiveSessionRewindPort } from '../../src/contracts/ports/runtime/liveSessionRewindPort.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const SESSION = 'sess-direction';
const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-checkpoint-dir-'));

const eventOf = (seq: number): SessionEvent => ({
  id: `${SESSION}-e${String(seq)}`,
  type: 'system',
  sessionId: SESSION,
  timestamp: '2026-12-12T00:00:00.000Z',
  seq,
  payload: { content: `e${String(seq)}` },
});

/** 记账回卷端口：只记调用，不改任何状态。 */
class SpyRewind implements LiveSessionRewindPort {
  public readonly calls: { readonly sessionId: string; readonly size: number }[] = [];

  public async rewind(sessionId: string, size: number): Promise<boolean> {
    this.calls.push({ sessionId, size });
    return true;
  }
}

test('回滚到「晚于当前历史」的检查点 ⇒ fail-closed 拒绝且不写盘、不回卷', async () => {
  const storage = new MemoryStorage();
  const rewind = new SpyRewind();
  const manager = new CheckpointManager(storage, { workspaceRoot: WS_ROOT, rewind });

  // 历史先前进到 5 条，打检查点 b；随后内存历史被截回 2 条（等价于先回滚到更早的检查点 a）。
  const five = [1, 2, 3, 4, 5].map(eventOf);
  manager.registerLiveEvents(SESSION, () => five);
  await manager.snapshot(SESSION, 'b');
  await storage.save(SESSION, five.slice(0, 2));
  manager.registerLiveEvents(SESSION, () => five.slice(0, 2));

  await assert.rejects(
    () => manager.rollback(SESSION, 'b'),
    /晚于当前历史/u,
    '晚于当前历史的回滚必须拒绝，而不是先写盘再抛错',
  );
  assert.deepEqual(await storage.load(SESSION), five.slice(0, 2), '拒绝时存储不得被改写');
  assert.deepEqual(rewind.calls, [], '拒绝时不得触发内存回卷');
});
