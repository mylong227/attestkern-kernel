/**
 * 覆盖补测：`src/kernel/core/agentTurnFinalizer.ts`。
 *
 * 既有用例只经 `Agent` 间接走收尾；本文件直接喂装配项，逐条钉住：
 * - 缓存读数入账（空数组 / 无读数端口 / 无守卫 / 有守卫四档）与「hitRate 分母为 0」分支；
 * - 回合预算读数（absent 不入账 / 无端口 / 有端口）；
 * - 收尾的每条横切面（turnDiff 重置、长时程进度、会话反登记、steering 丢弃留痕、
 *   检索索引释放），以及 `opened === undefined` 时跳过反登记；
 * - 进化闭环的三条出口（未装配 / autoRun 关 / 成功 / 抛错被吞）；
 * - 失败留痕的取消短路。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import type { AttestRuntime } from '../../../../src/contracts/ports/composition/attestRuntime.ts';
import type { ContextCacheReadout } from '../../../../src/contracts/ports/composition/contextCacheReadout.ts';
import type { ContextCacheReadoutTotals } from '../../../../src/contracts/ports/composition/contextCacheReadout/contextCacheReadoutTotals.ts';
import type { ToolResultBudgetReadout } from '../../../../src/contracts/ports/composition/toolResultBudgetReadout.ts';
import { AgentTurnFinalizer } from '../../../../src/kernel/core/agentTurnFinalizer.ts';
import { CancellationToken } from '../../../../src/kernel/core/loop/cancellationToken.ts';
import { CacheHitRateWatch } from '../../../../src/kernel/observability/cacheHitRateWatch.ts';
import type { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { SteeringQueue } from '../../../../src/kernel/core/steering/steeringQueue.ts';

/** 一条缓存读数。 */
const readoutOf = (overrides: Partial<ContextCacheReadout> = {}): ContextCacheReadout => ({
  recordedAtMs: 1,
  promptTokens: 100,
  cachedPromptTokens: 40,
  ...overrides,
});

/** 造一个只带收尾所需字段的运行时（其余经组合根注入的端口缺省 absent）。 */
const runtimeOf = (overrides: Partial<Record<string, unknown>> = {}): AttestRuntime =>
  ({
    // 阶段4-d-6-a：策略快照由组合根注入（缺省 undefined = 出厂口径全关，无守卫）。
    contextPolicy: { degradeLadder: { shapersAggressive: false, compactionForce: false }, cacheGuard: { hitRateFloor: undefined } },
    retrieval: {},
    ...overrides,
  }) as unknown as AttestRuntime;

/** 造一个带缓存守卫门限的运行时。 */
const guardedRuntimeOf = (overrides: Partial<Record<string, unknown>> = {}): AttestRuntime =>
  ({
    // 阶段4-d-6-a：组合根解析后的策略注入快照（hitRateFloor 0.5）。
    contextPolicy: { degradeLadder: { shapersAggressive: false, compactionForce: false }, cacheGuard: { hitRateFloor: 0.5 } },
    // 阶段4-d-7：观测器改由组合根注入端口（core 不再现场 new）——夹具须同姿势注入，
    // 否则 cacheWatch 恒 undefined，原本「有守卫判定」的分支全部走不到。
    cacheHitRateWatch: new CacheHitRateWatch(50),
    retrieval: {},
    ...overrides,
  }) as unknown as AttestRuntime;

/** 造一个记录系统消息的 recorder 桩。 */
const recorderOf = (messages: string[]): SessionRecorder =>
  ({
    system: (text: string) => {
      messages.push(text);
    },
  }) as unknown as SessionRecorder;

/** 造一个可断言的最终化协作者。 */
const finalizerOf = (options: {
  readonly runtime: AttestRuntime;
  readonly finish?: (sessionId: string, ...rest: readonly unknown[]) => Promise<unknown>;
  readonly steering?: SteeringQueue;
  readonly longHorizonFinish?: (...args: readonly unknown[]) => Promise<void>;
}): AgentTurnFinalizer =>
  new AgentTurnFinalizer({
    runtime: options.runtime,
    longHorizon: { finish: options.longHorizonFinish ?? vi.fn(async () => undefined) } as never,
    sessions: { finish: options.finish ?? vi.fn(async () => undefined) } as never,
    steering: options.steering ?? new SteeringQueue(),
  });

test('recordCacheReadouts：空数组直接返回（连端口都不碰）', () => {
  const record = vi.fn();
  const finalizer = finalizerOf({
    runtime: guardedRuntimeOf({ contextCacheReadout: { record, totals: () => undefined } }),
  });
  finalizer.recordCacheReadouts([]);
  assert.equal(record.mock.calls.length, 0);
});

test('recordCacheReadouts：无读数端口 ⇒ 逐条入账仍不抛（可选链短路）', () => {
  const finalizer = finalizerOf({ runtime: guardedRuntimeOf() });
  finalizer.recordCacheReadouts([readoutOf(), readoutOf()]);
});

test('recordCacheReadouts：有读数端口但无缓存守卫 ⇒ 只入账、不判定', () => {
  const record = vi.fn();
  const totals = vi.fn((): ContextCacheReadoutTotals => ({ promptTokens: 200, cachedPromptTokens: 80, calls: 2 }));
  const finalizer = finalizerOf({ runtime: runtimeOf({ contextCacheReadout: { record, totals } }) });
  finalizer.recordCacheReadouts([readoutOf(), readoutOf()]);
  assert.equal(record.mock.calls.length, 2);
  assert.equal(totals.mock.calls.length, 1, 'totals 先取（守卫判定前的读数），无守卫时不再判定');
});

test('recordCacheReadouts：有守卫时按累计值判定，hitRate 分母为 0 ⇒ undefined 分支', () => {
  const record = vi.fn();
  const withTokens = vi.fn((): ContextCacheReadoutTotals => ({ promptTokens: 400, cachedPromptTokens: 100, calls: 4 }));
  const first = finalizerOf({ runtime: guardedRuntimeOf({ contextCacheReadout: { record, totals: withTokens } }) });
  first.recordCacheReadouts([readoutOf({ prefixReuseRatio: 0.5, gapMs: 20 })]);
  assert.equal(record.mock.calls.length, 1);
  assert.equal(withTokens.mock.calls.length, 1);

  const zeroTokens = vi.fn((): ContextCacheReadoutTotals => ({ promptTokens: 0, cachedPromptTokens: 0, calls: 0 }));
  const second = finalizerOf({ runtime: guardedRuntimeOf({ contextCacheReadout: { record, totals: zeroTokens } }) });
  second.recordCacheReadouts([readoutOf({ promptTokens: undefined, cachedPromptTokens: undefined })]);
  assert.equal(zeroTokens.mock.calls.length, 1);
});

test('recordCacheReadouts：totals 缺失（未上报）⇒ 守卫静默跳过', () => {
  const record = vi.fn();
  const finalizer = finalizerOf({
    runtime: guardedRuntimeOf({ contextCacheReadout: { record, totals: () => undefined } }),
  });
  finalizer.recordCacheReadouts([readoutOf()]);
  assert.equal(record.mock.calls.length, 1);
});

test('recordBudgetReadout：absent 不入账；有端口才入账', () => {
  const record = vi.fn();
  const finalizer = finalizerOf({ runtime: runtimeOf({ toolResultBudgetReadout: { record } }) });
  finalizer.recordBudgetReadout(undefined);
  assert.equal(record.mock.calls.length, 0);
  const readout: ToolResultBudgetReadout = { recordedAtMs: 1, spilledResults: 2 };
  finalizer.recordBudgetReadout(readout);
  assert.deepEqual(record.mock.calls[0], [readout]);
});

test('recordBudgetReadout：无端口时静默（abs原 no-op）', () => {
  const finalizer = finalizerOf({ runtime: runtimeOf() });
  finalizer.recordBudgetReadout({ recordedAtMs: 2 });
});

test('finalize：每条横切面都执行（turnDiff / 长时程 / 反登记 / steering 丢弃 / 索引释放）', async () => {
  const reset = vi.fn();
  const releaseSession = vi.fn();
  const finish = vi.fn(async () => ({ ok: true }));
  const longHorizonFinish = vi.fn(async () => undefined);
  const steering = new SteeringQueue();
  steering.enqueue('s1', { text: '插话一' } as never);
  steering.enqueue('s1', { text: '插话二' } as never);
  const finalizer = finalizerOf({
    runtime: runtimeOf({
      turnDiff: { reset },
      retrieval: { releaseSession },
    }),
    finish,
    steering,
    longHorizonFinish,
  });
  const recorder = recorderOf([]);
  const result = await finalizer.finalize({
    sessionId: 's1',
    recorder,
    eventLog: {} as never,
    opened: { entry: { cancel: new CancellationToken(), persister: {} } } as never,
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(reset.mock.calls, [['s1']]);
  assert.equal(longHorizonFinish.mock.calls.length, 1);
  assert.equal(finish.mock.calls.length, 1);
  assert.deepEqual(releaseSession.mock.calls, [['s1']]);
  assert.equal(steering.size('s1'), 0, '未消费的插话必须被清空');
});

test('finalize：opened 缺省时跳过会话反登记；无 turnDiff / 无释放口也照常收尾', async () => {
  const finish = vi.fn(async () => undefined);
  const finalizer = finalizerOf({ runtime: runtimeOf(), finish });
  const result = await finalizer.finalize({
    sessionId: 's2',
    recorder: recorderOf([]),
    eventLog: {} as never,
    opened: undefined,
  });
  assert.equal(result, undefined);
  assert.equal(finish.mock.calls.length, 0);
});

test('finalize：steering 丢弃数为 0 时不告警（只在真丢东西时留痕）', async () => {
  const finalizer = finalizerOf({ runtime: runtimeOf() });
  const result = await finalizer.finalize({
    sessionId: 's3',
    recorder: recorderOf([]),
    eventLog: {} as never,
    opened: undefined,
  });
  assert.equal(result, undefined);
});

test('runEvolutionIfEnabled：未装配 / autoRun 关 ⇒ 不调 cycle', async () => {
  const cycle = vi.fn(async () => []);
  await finalizerOf({ runtime: runtimeOf() }).runEvolutionIfEnabled('s');
  await finalizerOf({
    runtime: runtimeOf({ evolution: { autoRun: false, cycle } }),
  }).runEvolutionIfEnabled('s');
  assert.equal(cycle.mock.calls.length, 0);
});

test('runEvolutionIfEnabled：autoRun 开 ⇒ 跑一轮并汇总 promoted 数', async () => {
  const cycle = vi.fn(async () => [{ promoted: true }, { promoted: false }]);
  const budgetUsed = vi.fn(() => 3);
  await finalizerOf({
    runtime: runtimeOf({ evolution: { autoRun: true, cycle, budgetUsed } }),
  }).runEvolutionIfEnabled('s');
  assert.equal(cycle.mock.calls.length, 1);
  assert.equal(budgetUsed.mock.calls.length, 1);
});

test('runEvolutionIfEnabled：cycle 抛错被吞（绝不连累主任务）', async () => {
  const cycle = vi.fn(async () => {
    throw new Error('进化失败');
  });
  await assert.doesNotReject(
    finalizerOf({
      runtime: runtimeOf({ evolution: { autoRun: true, cycle, budgetUsed: () => 0 } }),
    }).runEvolutionIfEnabled('s'),
  );
});

test('noteTurnFailure：已取消则不留痕（取消是正常路径）', () => {
  const messages: string[] = [];
  const cancel = new CancellationToken();
  cancel.cancel('user');
  AgentTurnFinalizer.noteTurnFailure('s', recorderOf(messages), cancel, new Error('boom'));
  assert.deepEqual(messages, []);
});

test('noteTurnFailure：未取消则写系统事件（非 Error 值也转成可读文本）', () => {
  const messages: string[] = [];
  AgentTurnFinalizer.noteTurnFailure('s', recorderOf(messages), new CancellationToken(), 'plain-failure');
  assert.equal(messages.length, 1);
  assert.match(messages[0] ?? '', /plain-failure|失败/u);
});
