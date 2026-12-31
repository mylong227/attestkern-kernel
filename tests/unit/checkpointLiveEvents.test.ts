/**
 * 检查点的内存事实源与自动快照键（2026-11-08 审计 P2 回归）。
 *
 * A. 工具侧 CheckpointManager 看不到 Agent 侧登记的内存事件源：两个实例由不同装配点构造
 *    （Agent 自带一个、工具侧由 SupportTools.governance 另建一个），旧实现把事件源存在实例字段里，
 *    于是工具打快照永远回落磁盘；write-behind 有 200ms 窗口 ⇒ 快照少记最后一批事件，
 *    回滚到该点等于丢掉刚发生的对话/工具结果。修复：进程级登记表，任何实例都可见。
 * B. 自动检查点每 20 步写一份**完整事件日志副本**到新 key（`auto-20/40/60…`），而 StoragePort
 *    没有 delete 通道 ⇒ 长回合每 20 步永久多一份全量副本。修复：滚动键 `auto`。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { CheckpointManager } from '../../src/kernel/adapters/storage/checkpointManager.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';
import { TurnPolicy } from '../../src/kernel/core/turn/turnPolicy.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import type { StoragePort } from '../../src/contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { StepRunner } from '../../src/kernel/composition/stepRunner.ts';

const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-checkpoint-'));

/** 记账存储：记录每个被 save 的 sessionId（含 `checkpoint:*` 合成键）。 */
class SpyStorage implements StoragePort {
  public readonly name = 'spy';
  public readonly savedKeys: string[] = [];
  private readonly inner = new MemoryStorage();

  /**
   * @param sessionId 合成键/会话 id。
   * @param events 完整事件列表。
   * @returns 无返回值。
   */
  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    this.savedKeys.push(sessionId);
    await this.inner.save(sessionId, events);
  }

  /**
   * @param sessionId 合成键/会话 id。
   * @returns 已存事件。
   */
  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.inner.load(sessionId);
  }
}

/** 每步只产出「工具步」的桩执行器（本用例只关心步进节奏与自动检查点）。 */
class ToolOnlyStepRunner {
  public readonly toolCallsOfLastStep: readonly never[] = [];
  public readonly toolResultsOfLastStep: readonly never[] = [];
  public readonly usageOfLastStep: undefined = undefined;

  /**
   * @returns 工具步。
   */
  public async run(): Promise<'tool'> {
    return 'tool';
  }

  /**
   * @returns 兜底总结文本（60 步全是工具步时需要）。
   */
  public async finalize(): Promise<string> {
    return '自动检查点测试完成';
  }
}

test('工具侧实例必须看到 Agent 侧登记的内存事件源（快照不得落后于 write-behind）', async () => {
  const storage = new SpyStorage();
  const sessionId = 'sess-live-events';
  // 磁盘落后：只有 1 条历史事件（模拟 write-behind 窗口内）。
  await storage.save(sessionId, [eventFactory.user(sessionId, '历史事件')]);
  // 内存事实源：1 条历史 + 2 条本回合新事件。
  const live: readonly SessionEvent[] = [
    eventFactory.user(sessionId, '历史事件'),
    eventFactory.assistant(sessionId, '本回合回复'),
    eventFactory.system(sessionId, '本回合工具结果'),
  ];

  const agentSide = new CheckpointManager(storage, { workspaceRoot: WS_ROOT });
  agentSide.registerLiveEvents(sessionId, () => live);
  const toolSide = new CheckpointManager(storage, { workspaceRoot: WS_ROOT });

  const meta = await toolSide.snapshot(sessionId, 'mid-turn');
  assert.equal(meta.eventCount, live.length, '工具侧快照必须取内存事实源，而不是落后的磁盘');
  const payload = await storage.load(`checkpoint:${sessionId}:mid-turn`);
  assert.equal(payload.length, live.length, '检查点载荷必须包含最后一批内存事件');

  // 反注册按 owner 身份生效：注销后回落到磁盘（离线/未开回合形态）。
  agentSide.unregisterLiveEvents(sessionId);
  const offline = await toolSide.snapshot(sessionId, 'after-turn');
  assert.equal(offline.eventCount, 1, '注销后快照应回落磁盘（不残留跨会话的内存持有）');
});

test('0 起始、有旧尾记录、回卷、溢出的事件续编，重开仍然可读', async () => {
  for (const [session, seqs] of [['zero', [0, 1]], ['mixed', [1, 2, undefined]],
    ['rewind', [1, 2, undefined, 3]], ['limit', [Number.MAX_SAFE_INTEGER]]] as const) {
    const storage = new JsonlStorage(WS_ROOT);
    const head = seqs.map(seq => ({ ...eventFactory.system(session, 'history'), ...(seq !== undefined && { seq }) }));
    await storage.save(session, head);
    const log = new AppendOnlyEventLog();
    log.hydrate(await storage.load(session));
    const recorder = new SessionRecorder(log, new SilentEventPort(), session);
    if (session === 'limit') {
      assert.throws(() => recorder.system('overflow'), { code: 'LIMIT_EXCEEDED' });
      assert.deepEqual(log.all(), head);
      continue;
    }
    if (session === 'rewind') recorder.rewindTo(3);
    const next = recorder.system('next');
    assert.equal(next.seq, session === 'zero' ? 2 : 3);
    if (session === 'rewind') await storage.save(session, log.all());
    else await storage.append(session, log.all(), head.length);
    assert.deepEqual(await new JsonlStorage(WS_ROOT).load(session), log.all());
  }
});

test('60 步自动检查点：滚动键 auto，60 步只保留 1 个检查点键（不是 3 份全量副本）', async () => {
  const storage = new SpyStorage();
  const sessionId = 'sess-auto-rolling';
  const manager = new CheckpointManager(storage, { workspaceRoot: WS_ROOT });
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), sessionId);
  const stepRunner = new ToolOnlyStepRunner() as unknown as StepRunner;
  const runner = new TurnRunner({
    stepRunner,
    recorder,
    policy: TurnPolicy.of({ maxSteps: 60 }),
    services: { autoCheckpoints: manager },
  });

  const outcome = await runner.run({ sessionId, workspaceRoot: WS_ROOT });
  assert.equal(outcome.steps, 60, '应跑满 60 步（否则测不到 3 个 20 步节点）');

  const autoKeys = storage.savedKeys.filter((key) => key.startsWith(`checkpoint:${sessionId}:`));
  assert.equal(
    new Set(autoKeys).size,
    1,
    `自动检查点必须复用同一个滚动键，实际写了：${autoKeys.join('、')}`,
  );
  assert.equal(autoKeys[0], `checkpoint:${sessionId}:auto`, '滚动键固定为 auto');
  assert.equal(autoKeys.length, 3, '60 步在 20/40/60 共触发 3 次快照写（但不产生新键）');
  assert.equal(
    storage.savedKeys.filter((key) => /^checkpoint:[^:]+:auto-\d+/u.test(key)).length,
    0,
    '不得再出现 auto-20/auto-40 这类一次性键',
  );

  const index = await manager.list(sessionId);
  assert.deepEqual(index.map((meta) => meta.label), ['auto'], '索引里只保留一项自动检查点');
});
