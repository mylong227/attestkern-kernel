/**
 * 回合收尾的单飞锁边界：`finish()` 必须持有在跑登记直到落盘完成。
 *
 * 旧实现先 `running.deleteIf` 再 flush/save：收尾数秒内并发 `resume` 能通过守卫，
 * 两个回合各自全量覆盖，事件历史分叉。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { CheckpointManagerPort } from '../../src/contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { StoragePort } from '../../src/contracts/ports/memory/storage/storagePort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AgentSessionRuntime } from '../../src/kernel/core/agentSessionRuntime.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';

/** 首次写入被闸门挡住的后端：用于观察 finish 在落盘期间是否仍持有单飞锁。 */
class GatedStorage implements StoragePort {
  public readonly name = 'gated';
  private readonly inner = new MemoryStorage();
  private releaseWrite: () => void = () => undefined;
  private readonly gate = new Promise<void>((resolve) => {
    this.releaseWrite = resolve;
  });

  public release(): void {
    this.releaseWrite();
  }

  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    await this.gate;
    await this.inner.save(sessionId, events);
  }

  public load(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.inner.load(sessionId);
  }

  public async append(
    sessionId: string,
    events: readonly SessionEvent[],
    fromCount: number,
  ): Promise<void> {
    await this.gate;
    await this.inner.append?.(sessionId, events, fromCount);
  }
}

/** 检查点端口替身：本用例不涉及快照。 */
const checkpoints: CheckpointManagerPort = {
  snapshot: async () => {
    throw new Error('unused');
  },
  rollback: async () => {
    throw new Error('unused');
  },
};

test('finish 在落盘完成前不释放单飞锁（并发 resume 必须被拒）', async () => {
  const storage = new GatedStorage();
  const events = new SilentEventPort();
  const runtime = new AgentSessionRuntime(storage, events, checkpoints);
  const releaseSlot = runtime.reserve('sess-finish-lock');
  const eventLog = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(eventLog, events, 'sess-finish-lock');
  recorder.system('hello');
  const opened = runtime.open('sess-finish-lock', recorder, eventLog);

  const finishing = runtime.finish('sess-finish-lock', opened.entry, eventLog, opened.entry.persister);
  // 让 finish 走到被闸门挡住的落盘处（事件循环一个 tick 足够，不依赖墙钟）。
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(runtime.ids().includes('sess-finish-lock'), true, '落盘未完成时必须仍登记在跑');
  assert.throws(
    () => runtime.reserve('sess-finish-lock'),
    /已有回合在跑/u,
    '落盘期间并发 resume 必须被单飞锁拒绝',
  );

  storage.release();
  await finishing;
  assert.equal(runtime.ids().includes('sess-finish-lock'), false, '落盘完成后必须释放');
  releaseSlot();
});
