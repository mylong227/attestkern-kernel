/**
 * M88 缓存读数逐步入账判据：
 *  - 每步完成即捕获（旧口径只记回合最后一步，长会话命中率被系统性低估）；
 *  - 预算熔断等半途返回不得拿上一步读数重复入账（捕获闸门 `completedRequests`）；
 *  - 失败回合已完成步骤的读数仍可冲账（`readoutsOfTurn` 在异常后保留）；
 *  - 读数带 gapMs / toolsPrefixReuseRatio 分因信号（有则带，没测到不臆造）。
 *  - 收尾协作者批量冲账：Σ 覆盖全部读数（`recordCacheReadouts`）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';
import { TurnPolicy } from '../../src/kernel/core/turn/turnPolicy.ts';
import { StepRunner } from '../../src/kernel/composition/stepRunner.ts';
import { AgentTurnFinalizer } from '../../src/kernel/core/agentTurnFinalizer.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { SteeringQueue } from '../../src/kernel/core/steering/steeringQueue.ts';
import { ContextCacheReadoutLedger } from '../../src/kernel/observability/contextCacheReadoutLedger.ts';
import { BudgetExceededError } from '../../src/contracts/errors/budgetExceededError.ts';
import type { AttestRuntime } from '../../src/contracts/ports/composition/attestRuntime.ts';
import type {
  ModelContextSnapshot,
  ModelUsage,
} from '../../src/contracts/ports/model/model.ts';
import type { StepOutcome } from '../../src/kernel/core/stepTypes/stepOutcome.ts';

/** 本文件会话 id。 */
const SESSION = 's-cache-readout-per-step';

/** 脚本化单步执行器：每步「完成一个请求」，读数/间隔/序列按脚本推进；脚本抛错则回合失败。 */
class ScriptedMeteredRunner {
  /** 模拟 StepRunner.completedRequests。 */
  public serial = 0;
  /** 每步产出（outcome），index 越界即抛错。 */
  private stepIndex = 0;
  /** gapOfLastStep 脚本：第 2 步起有间隔。 */
  public gapOfLastStep: number | undefined = undefined;

  /**
   * @param script 每步脚本：返回 outcome；抛错则回合失败（半途返回不会推进序列）。
   */
  public constructor(
    private readonly script: ReadonlyArray<() => StepOutcome | Promise<StepOutcome>>,
  ) {}

  /** @returns 本步上下文快照（恒同值）。 */
  public get contextOfLastStep(): ModelContextSnapshot {
    return { prefixReuseRatio: 0.9, toolsPrefixReuseRatio: 0.6 } as ModelContextSnapshot;
  }

  /** @returns 本步工具调用（失控检测观测；恒空——不触发 V2 熔断）。 */
  public get toolCallsOfLastStep(): readonly never[] {
    return [];
  }

  /** @returns 本步工具结果（冗余取回检测；恒空）。 */
  public get toolResultsOfLastStep(): readonly never[] {
    return [];
  }

  /** @returns 本步用量（恒同值）。 */
  public get usageOfLastStep(): ModelUsage {
    return { promptTokens: 1000, cachedPromptTokens: 800 } as ModelUsage;
  }

  /** @returns 完成请求计数（逐步 +1；半途返回不推进——闸门判据的关键）。 */
  public get completedRequests(): number {
    return this.serial;
  }

  /**
   * 执行一步：按脚本推进序列与间隔（脚本抛错时序列不推进——模拟半途返回）。
   * @returns 脚本 outcome。
   */
  public async run(): Promise<StepOutcome> {
    const step = this.script[this.stepIndex];
    this.stepIndex += 1;
    if (step === undefined) {
      throw new Error('脚本步数耗尽');
    }
    const outcome = await step();
    this.serial += 1;
    this.gapOfLastStep = this.serial >= 2 ? 1500 : undefined;
    return outcome;
  }
}

/** 组装 TurnRunner（recorder + 脚本步执行器）。 */
const rigOf = (step: ScriptedMeteredRunner): TurnRunner =>
  new TurnRunner({
    stepRunner: step as unknown as StepRunner,
    recorder: new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION),
    policy: TurnPolicy.of({ maxSteps: 4 }),
  });

test('m88-cache-readout-per-step: 每步完成即捕获——工具步+文本步产出两条读数', async () => {
  const step = new ScriptedMeteredRunner([() => 'tool', () => 'text']);
  const runner = rigOf(step);
  await runner.run({ sessionId: SESSION, workspaceRoot: '/ws' });
  const readouts = runner.readoutsOfTurn;
  assert.equal(readouts.length, 2, '两步回合必须产出两条读数（旧口径只有 1 条）');
  assert.equal(readouts[0]?.promptTokens, 1000);
  assert.equal(readouts[1]?.promptTokens, 1000);
  assert.equal(readouts[0]?.gapMs, undefined, '首条请求无基准，gapMs 必须缺省');
  assert.equal(readouts[1]?.gapMs, 1500, '第二条读数必须带间隔分因信号');
  assert.equal(readouts[1]?.toolsPrefixReuseRatio, 0.6, '读数必须带 tools 前缀复用率');
});

test('m88-cache-readout-per-step: 预算熔断半途返回不得重复入账上一步读数', async () => {
  const step = new ScriptedMeteredRunner([
    () => 'tool',
    (): StepOutcome => {
      // 模拟 requestModel 抛预算异常：serial 不推进（请求未完成）。
      throw new BudgetExceededError('预算耗尽', { limitUsd: 1, spentUsd: 1, model: 'm' });
    },
  ]);
  const runner = rigOf(step);
  await runner.run({ sessionId: SESSION, workspaceRoot: '/ws' });
  const readouts = runner.readoutsOfTurn;
  assert.equal(readouts.length, 1, '熔断步没有新请求完成，不得捕获');
  assert.equal(
    readouts.filter((readout) => readout.promptTokens === 1000).length,
    1,
    '第 1 步的读数不得被熔断步重复入账',
  );
});

test('m88-cache-readout-per-step: 失败回合已完成步骤的读数保留（可冲账）', async () => {
  const step = new ScriptedMeteredRunner([
    () => 'tool',
    (): StepOutcome => {
      throw new Error('第 2 步模型崩溃');
    },
  ]);
  const runner = rigOf(step);
  await assert.rejects(runner.run({ sessionId: SESSION, workspaceRoot: '/ws' }), /模型崩溃/u);
  assert.equal(runner.readoutsOfTurn.length, 1, '失败回合已完成步骤的读数必须保留');
});

test('m88-cache-readout-per-step: recordCacheReadouts 批量冲账——Σ 覆盖全部读数', () => {
  const ledger = new ContextCacheReadoutLedger();
  const finalizer = new AgentTurnFinalizer({
    runtime: { contextCacheReadout: ledger, config: {} } as unknown as AttestRuntime,
    longHorizon: undefined as unknown as never,
    sessions: undefined as unknown as never,
    steering: new SteeringQueue(),
  });
  finalizer.recordCacheReadouts([]);
  assert.equal(ledger.totals(), undefined, '空冲账必须是 no-op');
  finalizer.recordCacheReadouts([
    { recordedAtMs: 1, promptTokens: 1000, cachedPromptTokens: 800 },
    { recordedAtMs: 2, promptTokens: 2000, cachedPromptTokens: 1200 },
  ]);
  const totals = ledger.totals();
  assert.equal(totals?.promptTokens, 3000, 'Σ prompt 必须覆盖全部读数');
  assert.equal(totals?.cachedPromptTokens, 2000);
  assert.equal(totals?.calls, 2);
  assert.equal(ledger.latest()?.recordedAtMs, 2, 'latest 为最后一条');
});
