/**
 * 覆盖补测：`src/kernel/core/agentStepAssembler.ts`。
 *
 * `AgentStepAssembler` 是**纯装配**（把运行时端口束接成 TurnRunner），单测的正确口径是
 * 「每种配置组合都装得出来、且可选件的在/不在都走到」——本文件用**最小运行时替身**
 * （只带装配会读的字段）覆盖：
 * - 检索供给的四种组合（off / bm25 / 带预算降档 / 带弱证据阈值 / rewriter=model / rerank=model）；
 * - 回合成本信封的开启条件（金额 > 0 且 budgetDegrade 在场）与缺省关闭；
 * - calibratedApproval / auditPrincipal / ctaStepUp / identity / effectJournal /
 *   authorizationLedger / todo / reviewer / fallbackModel / attachmentSpiller /
 *   failureAdvisor / turnDiff / longTermMemory / memoryExtractor / workflowMemory 的透传分支；
 * - 完成闸门的两条路径（组合根工厂无闸门 / 有闸门 + 长时程协调器包装）。
 *
 * 运行时替身不触网、不落盘、不起子进程。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import type { CompletionGate } from '../../../../src/contracts/ports/runtime/completionGate/completionGate.ts';
import { AgentStepAssembler } from '../../../../src/kernel/composition/agentStepAssembler.ts';
import { CancellationToken } from '../../../../src/kernel/core/loop/cancellationToken.ts';
import type { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { SteeringQueue } from '../../../../src/kernel/core/steering/steeringQueue.ts';
import { TurnRunner } from '../../../../src/kernel/core/turnRunner.ts';
import { AuditRecorderFactory } from '../../../../src/kernel/receipts/auditRecorder/auditRecorderFactory.ts';
import { RetrievalContextSupplyFactory } from '../../../../src/kernel/context/retrievalContextSupplyFactory.ts';
import { RepoMapInjectorFactory } from '../../../../src/kernel/composition/repoMapInjectorFactory.ts';
import { taintEvaluator, ctaAttestationBuilder, delegationChain, conformalSnapshotId, riskScorer } from '../../../fixtures/corePorts4d6.ts';
import type { TokenEstimatorCalibrator } from '../../../../src/foundation/tokenEstimatorCalibrator.ts';

/** 默认脚本模型（装配只读 `name`）。 */
const modelOf = (): { readonly name: string; readonly generate: () => Promise<never> } => ({
  name: 'probe-model',
  generate: async () => {
    throw new Error('装配测试不调用模型');
  },
});

/** 造一个最小运行时替身（`overrides` 用于打开可选注入面）。 */
const runtimeOf = (config: Record<string, unknown>, overrides: Record<string, unknown> = {}): never =>
  ({
    config: {
      workspaceRoot: 'C:\\attestkern-cov-r-ws',
      compactionMaxTokens: 4096,
      compactionKeepRecent: 2,
      ...config,
    },
    model: modelOf(),
    tools: { lastFailure: () => undefined },
    approvals: {},
    sandbox: {},
    gate: {},
    toolResourceGate: {},
    supervisor: {},
    spiller: {},
    storage: { location: 'C:\\attestkern-cov-r-state' },
    auditRecorderFactory: new AuditRecorderFactory(),
    retrieval: {},
    // 4-d-3-c：repo-map 注入器工厂随组合根装配（workspaceRoot 在位 + 默认启用 ⇒ 缺工厂 fail-closed）。
    repoMapInjectorFactory: new RepoMapInjectorFactory(),
    taintEvaluator,
    ctaAttestationBuilder,
    delegationChain,
    conformalSnapshotId,
    riskScorer,
    ...overrides,
  }) as never;

/** 造一个最小 deps 束。 */
const depsOf = (overrides: Record<string, unknown> = {}): never =>
  ({
    runtime: runtimeOf({}),
    calibration: {} as TokenEstimatorCalibrator,
    repoMapEnabled: true,
    reviewBlock: undefined,
    autoCheckpoints: {},
    longHorizon: { checklistFor: () => undefined },
    steering: new SteeringQueue(),
    ...overrides,
  }) as never;

/** 造一个 recorder 桩。 */
const recorderOf = (): SessionRecorder =>
  ({
    sessionId: () => 'session-probe',
    system: () => undefined,
    allEvents: () => [],
  }) as unknown as SessionRecorder;

/** 造一个 turn 输入。 */
const turnOf = (overrides: Record<string, unknown> = {}): never =>
  ({
    recorder: recorderOf(),
    signal: new CancellationToken().toAbortSignal(),
    persister: {},
    reasoningEffort: 'high',
    policySnapshotHash: 'policy-hash',
    effectJournal: undefined,
    authorizationLedger: undefined,
    ...overrides,
  }) as never;

test('最小装配：默认配置（检索 off / 无预算降档）装出 TurnRunner', () => {
  const runner = AgentStepAssembler.assemble(depsOf(), turnOf());
  assert.ok(runner instanceof TurnRunner);
});

test('检索供给：bm25 + rewriter=model + rerank=model + 弱证据阈值 + 预算降档', () => {
  const runner = AgentStepAssembler.assemble(
    depsOf({
      runtime: runtimeOf(
        {
          promptInjectionGuardThresholds: { weak: 0.3 },
        },
        {
          budgetDegrade: { shouldDegrade: false },
          // 阶段4-d-3：供给启用 ⇒ 必须装配工厂（core 只认端口；缺失 fail-closed NOT_CONFIGURED）。
          retrievalContextSupplyFactory: new RetrievalContextSupplyFactory(modelOf() as never),
          // 阶段4-d-6-a：策略解析结果是组合根注入（core 不再读 config 段自解析）。
          retrievalContextPolicy: { mode: 'bm25', rewriter: 'model', rerank: 'model', maxSnippets: 2, maxTokens: 64 },
        },
      ),
      capflowAssessor: { observeInjection: () => undefined },
    }),
    turnOf(),
  );
  assert.ok(runner instanceof TurnRunner);
});

test('检索供给：bm25 但 rewriter/rerank 保持 off（工厂不再构造模型适配器）', () => {
  const runner = AgentStepAssembler.assemble(
    depsOf({
      runtime: runtimeOf(
        {},
        {
          retrievalContextSupplyFactory: new RetrievalContextSupplyFactory(modelOf() as never),
          retrievalContextPolicy: { mode: 'bm25', rewriter: 'off', rerank: 'off', maxSnippets: 1, maxTokens: 32 },
        },
      ),
    }),
    turnOf(),
  );
  assert.ok(runner instanceof TurnRunner);
});

test('检索供给：供给启用但工厂缺席 ⇒ fail-closed NOT_CONFIGURED（不静默跳过）', () => {
  assert.throws(
    () =>
      AgentStepAssembler.assemble(
        depsOf({
          runtime: runtimeOf(
            {},
            { retrievalContextPolicy: { mode: 'bm25', rewriter: 'off', rerank: 'off', maxSnippets: 1, maxTokens: 32 } },
          ),
        }),
        turnOf(),
      ),
    /NOT_CONFIGURED|未装配/u,
  );
});

test('回合成本信封：金额 > 0 且 budgetDegrade 在场 ⇒ 构造（随 TurnPolicy 进 TurnRunner）', () => {
  const runner = AgentStepAssembler.assemble(
    depsOf({
      runtime: runtimeOf(
        { turnCostEnvelopeUsd: 2, turnTokenBudget: 1000, fallbackModel: 'fallback' },
        { budgetDegrade: { shouldDegrade: false } },
      ),
    }),
    turnOf(),
  );
  assert.ok(runner instanceof TurnRunner);
});

test('回合成本信封：金额 0 / budgetDegrade 缺失 ⇒ 不构造（条件与分支都走到）', () => {
  for (const config of [{ turnCostEnvelopeUsd: 0 }, { turnCostEnvelopeUsd: undefined }, {}]) {
    const runner = AgentStepAssembler.assemble(
      depsOf({
        runtime: runtimeOf(config, { budgetDegrade: { shouldDegrade: false } }),
      }),
      turnOf(),
    );
    assert.ok(runner instanceof TurnRunner);
  }
  const withoutBudget = AgentStepAssembler.assemble(
    depsOf({ runtime: runtimeOf({ turnCostEnvelopeUsd: 3 }) }),
    turnOf(),
  );
  assert.ok(withoutBudget instanceof TurnRunner);
});

test('可选注入面：calibratedApproval / auditPrincipal / ctaStepUp / identity / 台账 / 便签 / 记忆全开', () => {
  const runner = AgentStepAssembler.assemble(
    depsOf({
      runtime: runtimeOf(
        {
          calibratedApproval: { enabled: true },
          auditRecords: true,
          auditPrincipal: { subject: 'probe' },
          ctaMode: 'warn',
          ctaStepUp: { kind: 'fake' },
          identity: { agentId: 'probe' },
          todo: { enabled: true },
          fragments: [],
          fallbackModel: 'fallback-model',
          toolCallTimeoutMs: 1000,
          repoMapContext: {},
        },
        {
          failureAdvisor: { suggest: () => undefined },
          attachmentSpiller: { spill: async () => undefined },
          turnDiff: { reset: () => undefined },
          longTermMemory: {},
          memoryExtractor: {},
          workflowMemory: {},
          reviewer: { review: async () => ({ ok: true }) },
          completionGateFactory: () => ({ check: async () => ({ ok: true }) }),
        },
      ),
      calibrationUnitsJournal: {},
      capflowAssessor: { observeInjection: () => undefined },
      capflowInheritedTask: '父代任务',
      reviewBlock: true,
    }),
    turnOf({ effectJournal: {}, authorizationLedger: {} }),
  );
  assert.ok(runner instanceof TurnRunner);
});

test('完成闸门：组合根工厂返回闸门 ⇒ 由长时程协调器包装后注入', () => {
  const gate: CompletionGate = { kind: 'status', verify: async () => undefined };
  const checklistFor = vi.fn((_session: string, inner: CompletionGate) => inner);
  const completionGateFactory = vi.fn(() => gate);
  const runner = AgentStepAssembler.assemble(
    depsOf({
      runtime: runtimeOf(
        { selfVerify: {} },
        { completionGateFactory, tools: { lastFailure: () => undefined } },
      ),
      longHorizon: { checklistFor },
    }),
    turnOf(),
  );
  assert.ok(runner instanceof TurnRunner);
  assert.equal(completionGateFactory.mock.calls.length, 1);
  assert.equal(checklistFor.mock.calls.length, 1);
  assert.equal(checklistFor.mock.calls[0]?.[1], gate);
});

test('完成闸门：组合根无工厂 ⇒ 传入 undefined 闸门（长时程仍被询问）', () => {
  const checklistFor = vi.fn(() => undefined);
  const runner = AgentStepAssembler.assemble(
    depsOf({
      runtime: runtimeOf({}),
      longHorizon: { checklistFor },
    }),
    turnOf(),
  );
  assert.ok(runner instanceof TurnRunner);
  assert.equal(checklistFor.mock.calls.length, 1);
  assert.equal((checklistFor.mock.calls as unknown as unknown[][])[0]?.[1], undefined);
});

test('turn.sessionState 缺省时自建（直接装配形态零行为变更）', () => {
  const runner = AgentStepAssembler.assemble(depsOf(), turnOf());
  assert.ok(runner instanceof TurnRunner);
});
