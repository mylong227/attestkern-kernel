/**
 * 覆盖补测（wave6 / 回合执行）：`core/turnRunner.ts` 的收尾边角——
 *  - workflow 记忆召回命中 ⇒ prime 文本作为 system 事件注入；
 *  - 每 20 步自动检查点失败 ⇒ 只告警，不打断回合；
 *  - 长期记忆蒸馏抛错 ⇒ 留下可观测告警（回合结果不受影响）；
 *  - rewindCompactionState 透传到 StepRunner。
 *
 * StepRunner 用脚本桩（不发模型、不碰磁盘）；recorder 用内存事件日志。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { ModelCallError } from '../../../../src/contracts/errors/modelCallError.ts';
import { CancelledError } from '../../../../src/foundation/cancelledError.ts';
import { EventPersister } from '../../../../src/kernel/core/loop/eventPersister.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { TurnCostEnvelope } from '../../../../src/kernel/core/loop/turnCostEnvelope.ts';
import { TurnPolicy } from '../../../../src/kernel/core/turn/turnPolicy.ts';
import { TurnRunner } from '../../../../src/kernel/core/turnRunner.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import type { CheckpointManagerPort } from '../../../../src/contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { LongTermMemoryPort } from '../../../../src/contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryExtractorPort } from '../../../../src/contracts/ports/memory/memoryExtractor/memoryExtractorPort.ts';
import type { StepOutcome, StepRunner } from '../../../../src/kernel/composition/stepRunner.ts';

const SESSION = 's-wave6-turn';

/** 脚本化 StepRunner：按脚本返回 outcome；脚本耗尽即返回 tool。 */
const runnerOf = (
  script: readonly StepOutcome[],
  overrides: Record<string, unknown> = {},
): { readonly runner: StepRunner; readonly rewind: ReturnType<typeof vi.fn> } => {
  const rewind = vi.fn();
  let index = 0;
  const step = {
    run: async (): Promise<StepOutcome> => {
      const outcome = script[index] ?? 'tool';
      index += 1;
      return outcome;
    },
    configureBudget: () => undefined,
    completedRequests: 0,
    contextOfLastStep: undefined,
    usageOfLastStep: undefined,
    gapOfLastStep: undefined,
    toolCallsOfLastStep: [],
    toolResultsOfLastStep: [],
    measuredTokensOfTurn: 0,
    nearSoftTokenBudget: false,
    finalize: undefined,
    rewindCompactionState: rewind,
    ...overrides,
  };
  return { runner: step as unknown as StepRunner, rewind };
};

/** 内存记录器（带一条 user 事件，使 workflow 召回有 task）。 */
const recorderOf = (): SessionRecorder => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION);
  recorder.user('跑一次 workflow 召回');
  return recorder;
};

test('TurnRunner：workflow 记忆召回命中 ⇒ prime 文本进 system 事件', async () => {
  const { runner } = runnerOf(['text']);
  const recorder = recorderOf();
  const run = new TurnRunner({
    stepRunner: runner,
    recorder,
    policy: TurnPolicy.of({ maxSteps: 2 }),
    services: {
      workflowMemory: {
        recall: async () => ([{ task: '旧任务', steps: ['read_file a.ts', 'edit b.ts'] }] as never),
        remember: async () => undefined,
      },
    },
  });
  await run.run({ sessionId: SESSION, workspaceRoot: '/ws' });
  const systems = recorder.allEvents().filter((event) => event.type === 'system');
  assert.ok(systems.some((event) => JSON.stringify(event.payload).includes('read_file a.ts')));
});

test('TurnRunner：第 20 步自动检查点抛错 ⇒ 只告警，回合照常收尾', async () => {
  const { runner } = runnerOf(Array.from({ length: 20 }, () => 'tool' as StepOutcome));
  const snapshot = vi.fn(async () => {
    throw new Error('检查点盘满');
  });
  const run = new TurnRunner({
    stepRunner: runner,
    recorder: recorderOf(),
    policy: TurnPolicy.of({ maxSteps: 20 }),
    services: { autoCheckpoints: { snapshot } as unknown as CheckpointManagerPort },
  });
  const outcome = await run.run({ sessionId: SESSION, workspaceRoot: '/ws' });
  assert.equal(snapshot.mock.calls.length, 1);
  assert.equal(outcome.truncated, true, '跑满步数上限必须如实标记未收敛');
});

test('TurnRunner：固化端口抛错 ⇒ 不影响回合结果（告警）', async () => {
  const consolidate = vi.fn(async () => {
    throw new Error('蒸馏模型 4xx');
  });
  const { runner } = runnerOf(['text'], { consolidateMemory: consolidate });
  const run = new TurnRunner({
    stepRunner: runner,
    recorder: recorderOf(),
    policy: TurnPolicy.of({ maxSteps: 2 }),
    services: {
      extractor: { consolidate } as unknown as MemoryExtractorPort,
      longTerm: {} as LongTermMemoryPort,
    },
  });
  const outcome = await run.run({ sessionId: SESSION, workspaceRoot: '/ws' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(consolidate.mock.calls.length, 1);
  assert.equal(outcome.truncated, false);
});

test('TurnRunner.rewindCompactionState：透传给 StepRunner（回滚后压缩游标对齐）', () => {
  const { runner, rewind } = runnerOf([]);
  const run = new TurnRunner({
    stepRunner: runner,
    recorder: recorderOf(),
    policy: TurnPolicy.of({ maxSteps: 1 }),
  });
  run.rewindCompactionState();
  assert.equal(rewind.mock.calls.length, 1);
});

test('同一回合最多重试两次，不计入完成步数，下一回合独立计数', async () => {
  const resets: number[] = [];
  let calls = 0;
  const { runner } = runnerOf([], {
    run: async () => {
      calls++;
      if (calls % 3 !== 0) throw new ModelCallError('rate limited', { status: 429, retryable: true });
      return 'tool';
    },
    resetStream: (attempt: number) => resets.push(attempt),
  });
  const turn = new TurnRunner({ stepRunner: runner, recorder: recorderOf(), policy: TurnPolicy.of({ maxSteps: 1 }) });
  for (let index = 0; index < 2; index++) {
    const outcome = await turn.run({ sessionId: SESSION, workspaceRoot: '/ws' });
    assert.equal(outcome.steps, 1);
    assert.equal(outcome.stopReason, 'max_steps');
  }
  assert.deepEqual(resets, [2, 3, 2, 3]);
  assert.equal(calls, 6);
});

test('重试通知期间取消，在下一次模型调用之前停止', async () => {
  const controller = new AbortController();
  const invoke = vi.fn(async () => {
    throw new ModelCallError('retry', { status: 503, retryable: true });
  });
  const { runner } = runnerOf([], { run: invoke, resetStream: () => controller.abort() });
  const turn = new TurnRunner({ stepRunner: runner, recorder: recorderOf(), policy: TurnPolicy.of({ maxSteps: 2 }) });
  await assert.rejects(turn.run({ sessionId: SESSION, workspaceRoot: '/ws', signal: controller.signal }), CancelledError);
  assert.equal(invoke.mock.calls.length, 1);
});

test('步后先冲刷调度再检查预算，Token 与成本同时触顶时保留两份通知并优先归因 Token', async () => {
  const order: string[] = [];
  const cost = { spentUsd: 0 };
  const recorder = recorderOf();
  const persister = new EventPersister(new MemoryStorage(), SESSION, () => recorder.allEvents());
  vi.spyOn(persister, 'schedule').mockImplementation(() => { order.push('persist'); });
  const { runner } = runnerOf([], {
    measuredTokensOfTurn: 10,
    run: async () => { cost.spentUsd = 2; return 'tool'; },
    enterBudgetWrapUp: () => order.push('wrap-up'),
    finalize: async () => { order.push('finalize'); return 'summary'; },
  });
  const turn = new TurnRunner({
    stepRunner: runner, recorder,
    policy: TurnPolicy.of({ maxSteps: 2, tokenBudget: 10, softTokenBudget: 8, turnCostEnvelope: new TurnCostEnvelope(cost, 1) }),
    services: { persister },
  });
  const result = await turn.run({ sessionId: SESSION, workspaceRoot: '/ws' });
  assert.equal(result.stopReason, 'token_budget');
  assert.equal(result.steps, 1);
  assert.equal(result.truncated, true);
  assert.equal(result.aborted, false);
  assert.deepEqual(order, ['persist', 'wrap-up', 'finalize']);
  assert.equal(recorder.allEvents().filter(event => event.type === 'system').length, 3);
});

test('复用执行器时，上一回合费用超限不应使下一回合失去费用保护', async () => {
  const cost = { spentUsd: 0 };
  const { runner } = runnerOf([], {
    run: async () => { cost.spentUsd += 1; return 'tool'; },
  });
  const turn = new TurnRunner({
    stepRunner: runner, recorder: recorderOf(),
    policy: TurnPolicy.of({ maxSteps: 3, turnCostEnvelope: new TurnCostEnvelope(cost, 2) }),
  });
  for (let index = 0; index < 2; index++) {
    const result = await turn.run({ sessionId: SESSION, workspaceRoot: '/ws' });
    assert.equal(result.stopReason, 'cost_envelope');
    assert.equal(result.steps, 2);
  }
  assert.equal(cost.spentUsd, 4);
});
