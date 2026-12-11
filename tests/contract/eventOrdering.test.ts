/**
 * 契约测试：事件顺序不变量（BOUNDARY「契约测试扩容」①）。
 *
 * 「模型所见即所记」的一次机检：一次 `runTask` 产生的事件流必须满足——
 *  - 首条是 `session_meta`，其后紧跟唯一一条 `user`（任务原文）；
 *  - 时间戳非减、`seq` 严格递增（SSE `Last-Event-ID` 与事件对账的根基）；
 *  - `tool_result` 永不先于其 `tool_call` 出现（任意前缀内 results ≤ calls），
 *    且数量守恒（每笔调用都落了结果）；
 *  - 最终 assistant 答案在最后一个 `tool_result` 之后（先干活、后汇报）；
 *  - 事件端口所见与存储落盘一致（同一事实源，不各说各话）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import type { EventPort, SessionEvent } from '../../src/index.ts';
import { Agent, AutoApproval, ConfigFactory, MemoryStorage, MockModel, PassthroughSandbox, Runtime } from '../../src/index.ts';
// 只审计主循环控制流：关掉 repo-map（慢且与断言无关）。vitest forks 每文件独立进程，不外溢。
process.env.ATTESTKERN_REPO_MAP = '0';

/** 录制端口：把 SessionEvent 原样收进数组（与 SilentEventPort 同形的零逻辑实现）。 */
class RecordingEventPort implements EventPort {
  public readonly name = 'recording';
  public readonly events: SessionEvent[] = [];
  public emit(event: SessionEvent): void {
    this.events.push(event);
  }
}

interface RunOutcome {
  readonly sessionId: string;
  readonly recorded: readonly SessionEvent[];
  readonly storage: MemoryStorage;
}

/** 跑一次 headless 任务并收回事件流（公开入口装配，MockModel 两步收敛）。 */
const runOnce = async (task: string): Promise<RunOutcome> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-order-'));
  const events = new RecordingEventPort();
  const storage = new MemoryStorage();
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 4,
      model: new MockModel(),
      storage,
      events,
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    });
    const result = await new Agent(await Runtime.createRuntime(config)).runTask(task);
    return { sessionId: result.sessionId, recorded: events.events, storage };
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

test('runTask 事件流满足顺序不变量', async () => {
  const { sessionId, recorded } = await runOnce('用一句话介绍自己');

  assert.ok(recorded.length >= 4, `事件过少：${String(recorded.length)}`);
  assert.equal(recorded[0]?.type, 'session_meta', '首条应为 session_meta');
  assert.equal(recorded[1]?.type, 'user', '第二条应为 user（任务原文）');
  assert.equal(
    recorded.filter((e) => e.type === 'user').length,
    1,
    '一个任务恰好一条 user 事件',
  );

  for (const event of recorded) {
    assert.equal(event.sessionId, sessionId, '全部事件归属同一会话');
  }

  for (let i = 1; i < recorded.length; i++) {
    const prev = recorded[i - 1];
    const curr = recorded[i];
    assert.ok(curr !== undefined && prev !== undefined, `事件 ${String(i)} 缺失`);
    assert.ok(
      curr.timestamp >= prev.timestamp,
      `事件 ${String(i)} 时间戳回退：${curr.timestamp} < ${prev.timestamp}`,
    );
  }

  let lastSeq = -1;
  for (const event of recorded) {
    if (event.seq !== undefined) {
      assert.ok(event.seq > lastSeq, `seq 回退：${String(event.seq)} <= ${String(lastSeq)}`);
      lastSeq = event.seq;
    }
  }

  let calls = 0;
  let results = 0;
  for (const event of recorded) {
    if (event.type === 'tool_call') calls += 1;
    if (event.type === 'tool_result') {
      results += 1;
      assert.ok(results <= calls, 'tool_result 出现在其 tool_call 之前');
    }
  }
  assert.equal(calls, results, 'tool_call 与 tool_result 数量守恒');
  assert.ok(calls >= 1, 'MockModel 首步应触发工具调用');

  const types = recorded.map((e) => e.type);
  const lastResult = types.lastIndexOf('tool_result');
  const lastAssistant = types.lastIndexOf('assistant');
  assert.ok(lastAssistant > lastResult, '最终 assistant 应在最后一个 tool_result 之后');
});

test('事件端口所见与存储落盘一致', async () => {
  const { sessionId, recorded, storage } = await runOnce('用一句话介绍自己');
  const persisted = await storage.load(sessionId);
  assert.deepEqual(persisted, recorded, '存储落盘与事件端口应互为同一事实源');
});
