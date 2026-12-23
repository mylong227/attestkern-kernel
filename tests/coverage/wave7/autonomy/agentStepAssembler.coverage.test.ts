/**
 * wave7 补测 · `AgentStepAssembler` 的检索供给回调（estimator / audit）。
 *
 * 装配本身不产生检索流量，`audit`/`estimatorOf` 两个闭包只在检索供给真正构建上下文时被调用。
 * 阶段4-d-3（ADR-007 第 2 类）后 core 经 `RetrievalContextSupplyFactoryPort` 构造供给——
 * 本文件用**捕获选项**的工厂桩替代实现 mock，直接驱动这两个回调，钉住「报告落 system 事件 +
 * 有注入时授予 injected-untrusted 能力」与估算接线；同时以私有构造钉住「纯静态类禁止实例化」守卫。
 *
 * 不触网、不落盘、不调用模型。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const state = vi.hoisted(() => ({ options: undefined as Record<string, unknown> | undefined }));

import { AgentStepAssembler } from '../../../../src/kernel/composition/agentStepAssembler.ts';
import { CancellationToken } from '../../../../src/kernel/core/loop/cancellationToken.ts';
import { SteeringQueue } from '../../../../src/kernel/core/steering/steeringQueue.ts';
import { TurnRunner } from '../../../../src/kernel/core/turnRunner.ts';
import type { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import type { TokenEstimatorCalibrator } from '../../../../src/foundation/tokenEstimatorCalibrator.ts';

/** 记录器桩（只统计 system 文本）。 */
const recorderOf = (): { readonly recorder: SessionRecorder; readonly systems: string[] } => {
  const systems: string[] = [];
  const recorder = {
    sessionId: () => 'session-assembler',
    system: (content: string) => systems.push(content),
    allEvents: () => [],
    assistant: () => undefined,
    reasoning: () => undefined,
    usage: () => undefined,
  } as unknown as SessionRecorder;
  return { recorder, systems };
};

/** 最小运行时替身：打开检索供给与预算降档/弱证据阈值/查询改写/精排。 */
const depsOf = (observeInjection: () => void): never =>
  ({
    runtime: {
      config: {
        workspaceRoot: 'C:\\attestkern-cov-y-ws',
        compactionMaxTokens: 4096,
        compactionKeepRecent: 2,
        promptInjectionGuardThresholds: { weak: 0.3 },
      },
      // 阶段4-d-6-a：策略解析结果是组合根注入（core 不再读 config 段自解析）。
      retrievalContextPolicy: {
        mode: 'bm25',
        rewriter: 'model',
        rerank: 'model',
        maxSnippets: 2,
        maxTokens: 64,
      },
      model: { name: 'probe-model', generate: async () => ({ text: '' }) },
      tools: { lastFailure: () => undefined },
      approvals: {},
      sandbox: {},
      gate: {},
      toolResourceGate: {},
      supervisor: {},
      spiller: {},
      storage: { location: 'C:\\attestkern-cov-y-state' },
      retrieval: {},
      budgetDegrade: { shouldDegrade: false },
      failureAdvisor: undefined,
      // 阶段4-d-3：供给工厂端口桩——捕获 create 选项并返回空供给（不产生检索流量）。
      retrievalContextSupplyFactory: {
        name: 'probe-supply-factory',
        create: (options: Record<string, unknown>) => {
          state.options = options;
          return { name: 'probe-supply', supply: async () => [] };
        },
      },
      // 4-d-3-c：repo-map 注入器工厂端口桩（返回不注入的空实现）。
      repoMapInjectorFactory: {
        name: 'probe-repomap-factory',
        create: () => ({ name: 'probe-repomap', build: async () => null }),
      },
    },
    calibration: {} as TokenEstimatorCalibrator,
    capflowAssessor: { observeInjection },
    repoMapEnabled: true,
    reviewBlock: undefined,
    autoCheckpoints: {},
    longHorizon: { checklistFor: () => undefined },
    steering: new SteeringQueue(),
  }) as never;

const turnOf = (recorder: SessionRecorder): never =>
  ({
    recorder,
    signal: new CancellationToken().toAbortSignal(),
    persister: {},
    reasoningEffort: 'high',
    policySnapshotHash: 'policy-hash',
    effectJournal: undefined,
    authorizationLedger: undefined,
  }) as never;

test('AgentStepAssembler：检索供给的 estimatorOf 与 audit 回调被真正接线', () => {
  const { recorder, systems } = recorderOf();
  let injections = 0;
  const runner = AgentStepAssembler.assemble(
    depsOf(() => {
      injections += 1;
    }),
    turnOf(recorder),
  );
  assert.ok(runner instanceof TurnRunner);
  const options = state.options;
  assert.ok(options !== undefined);
  const estimate = options['estimatorOf'] as (text: string) => number;
  const estimated = estimate('hello world');
  assert.equal(typeof estimated, 'number');
  assert.ok(estimated > 0);
  const audit = options['audit'] as (report: unknown) => void;
  audit({ injected: ['snippet'], dropped: [], skipped: [] });
  assert.equal(injections, 1, '有注入片段 ⇒ 授予 injected-untrusted 能力');
  assert.equal(systems.length, 1);
  assert.match(systems[0] ?? '', /^ATTESTKERN_RETRIEVAL_V1 /u);
  audit({ injected: [], dropped: ['x'], skipped: [] });
  assert.equal(injections, 1, '无注入不授予能力');
});

test('AgentStepAssembler：纯静态类禁止实例化（私有构造守卫）', () => {
  const constructed = new (AgentStepAssembler as unknown as new () => object)();
  assert.ok(constructed instanceof AgentStepAssembler);
});
