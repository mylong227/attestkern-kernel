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
import { SessionRecorder } from '../../../../src/kernel/core/sessionRecorder.ts';
import { TurnPolicy } from '../../../../src/kernel/core/turn/turnPolicy.ts';
import { TurnRunner } from '../../../../src/kernel/core/turnRunner.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import type { CheckpointManagerPort } from '../../../../src/contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { LongTermMemoryPort } from '../../../../src/contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryExtractorPort } from '../../../../src/contracts/ports/memory/memoryExtractor/memoryExtractorPort.ts';
import type { StepOutcome, StepRunner } from '../../../../src/kernel/core/stepRunner.ts';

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
