/**
 * wave7 补测 · `AgentStepAssembler` 的检索供给回调（estimator / audit）。
 *
 * 装配本身不产生检索流量，`audit`/`estimatorOf` 两个闭包只在检索供给真正构建上下文时被调用。
 * 阶段4-d-3（ADR-007 第 2 类）后 core 经 `RetrievalContextSupplyFactoryPort` 构造供给——
 * 本文件用**捕获选项**的工厂桩替代实现 mock，直接驱动这两个回调，钉住「报告落 system 事件 +
 * 有注入时授予 injected-untrusted 能力」与估算接线，检查不同回合的审计记录互不串写。
 *
 * 不触网、不落盘、不调用模型。
 */
import assert from 'node:assert/strict';
import { test, vi, expectTypeOf } from 'vitest';

import type {
  RetrievalContextSupplyOptions, RetrievalSupplyReport,
} from '../../../../src/contracts/ports/context/retrievalContextSupplyFactoryPort.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { AgentStepAssembler } from '../../../../src/kernel/composition/agentStepAssembler.ts';
import { CancellationToken } from '../../../../src/kernel/core/loop/cancellationToken.ts';
import { SteeringQueue } from '../../../../src/kernel/core/steering/steeringQueue.ts';
import { TurnRunner } from '../../../../src/kernel/core/turnRunner.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { TokenEstimatorCalibrator } from '../../../../src/foundation/tokenEstimatorCalibrator.ts';

const report: RetrievalSupplyReport = {
  mode: 'bm25', queryChars: 9, rewritten: false, reranked: false, searched: 1,
  injected: [{ sourceDocId: 'snippet', score: 1 }], droppedByGuard: 0, skippedByBudget: 0, degraded: false,
};

/** 最小运行时替身：打开检索供给与预算降档/弱证据阈值/查询改写/精排。 */
const depsOf = (observeInjection: () => void, capture: (options: RetrievalContextSupplyOptions) => void): never =>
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
        create: (options: RetrievalContextSupplyOptions) => {
          capture(options);
          return { name: 'probe-supply', supply: async () => [] };
        },
      },
      // 4-d-3-c：repo-map 注入器工厂端口桩（返回不注入的空实现）。
      repoMapInjectorFactory: {
        name: 'probe-repomap-factory',
        create: () => ({ name: 'probe-repomap', build: async () => null }),
      },
    },
    calibration: new TokenEstimatorCalibrator(),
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

const assemble = (sessionId: string) => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);
  const grant = vi.fn();
  const capture = vi.fn<(options: RetrievalContextSupplyOptions) => void>();
  const runner = AgentStepAssembler.assemble(depsOf(grant, capture), turnOf(recorder));
  assert.equal(capture.mock.calls.length, 1);
  const options = capture.mock.calls[0]?.[0];
  assert.ok(options?.audit);
  return { runner, recorder, grant, audit: options.audit, estimate: options.estimatorOf };
};

test('AgentStepAssembler：检索估算器可用，只有注入片段时授予能力', () => {
  const { runner, recorder, grant, audit, estimate } = assemble('probe');
  assert.ok(runner instanceof TurnRunner);
  const estimated = estimate('hello world');
  assert.equal(typeof estimated, 'number');
  assert.ok(estimated > 0);
  audit(report);
  assert.equal(grant.mock.calls.length, 1);
  const events = recorder.allEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, 'system');
  assert.deepEqual(events[0]?.payload, { content: `ATTESTKERN_RETRIEVAL_V1 ${JSON.stringify(report)}` });
  audit({ ...report, injected: [], droppedByGuard: 1 });
  assert.equal(grant.mock.calls.length, 1, '丢弃的片段不授予能力');
  assert.equal(recorder.allEvents().length, 2);
});

test('AgentStepAssembler：先装配的回合在下一次装配后仍写入原记录器', () => {
  expectTypeOf(AgentStepAssembler).not.toExtend<new () => object>();
  const first = assemble('first');
  const second = assemble('second');
  assert.notEqual(first.runner, second.runner);
  first.audit(report);
  assert.equal(first.grant.mock.calls.length, 1);
  assert.equal(second.grant.mock.calls.length, 0);
  assert.deepEqual(first.recorder.allEvents().map(event => event.sessionId), ['first']);
  assert.deepEqual(second.recorder.allEvents(), []);
});
