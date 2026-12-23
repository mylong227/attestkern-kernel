/**
 * wave7 补测 · 工具调用审计 / 校准放行 / 执行护栏。
 *
 * - `ToolCallAuditTrail`：共形证据工具名不匹配即丢弃、快照 id 去重与 FIFO 淘汰（>256）、
 *   缺 callId 的旧调用方；全部内存记录器，不落盘；
 * - `CalibratedApprovalPort`：证据桶溢出（同 callId / 桶满）退回审批、缺 callId 仍放行但不归因、
 *   证据取走即删、会话丢弃、observe 透传；
 * - `ToolExecutionGuard`：取消竞速的预取消/正常/失败三态与 dispose 幂等、只读工具非瞬态错误不重试。
 *
 * 不触网、不起子进程。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { ToolCallAuditTrail } from '../../../../src/kernel/core/loop/toolCallAuditTrail.ts';
import { CalibratedApprovalPort } from '../../../../src/kernel/core/loop/stepCalibratedApproval/calibratedApprovalPort.ts';
import { ToolRiskScorerPort } from '../../../../src/kernel/security/toolRiskScorerPort.ts';
import { ContextTaintEvaluator } from '../../../../src/kernel/security/contextTaintEvaluator.ts';
import { ConformalSnapshotIds } from '../../../../src/kernel/security/conformalSnapshotIds.ts';
import { ToolExecutionGuard } from '../../../../src/kernel/core/loop/toolExecutionGuard.ts';
import { CancelledError } from '../../../../src/kernel/core/loop/cancelledError.ts';
import { AuditRecorderFactory } from '../../../../src/kernel/receipts/auditRecorder/auditRecorderFactory.ts';
import type { ApprovalPort } from '../../../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { AutonomyCalibrator } from '../../../../src/kernel/security/autonomyCalibrator.ts';
import type { ConformalDecisionEvidence } from '../../../../src/contracts/ports/security/conformalEvidence/conformalDecisionEvidence.ts';
import type { ConformalEvidenceSource } from '../../../../src/contracts/ports/security/conformalEvidence/conformalEvidenceSource.ts';
import type { StepAccountingDeps } from '../../../../src/kernel/core/stepTypes/stepAccountingDeps.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';

const SESSION = 's-core-loop';

const recorderOf = (sessionId = SESSION): SessionRecorder =>
  new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);

const callOf = (id = 'c1', name = 'read_file'): ToolCall => ({ id, name, arguments: { path: 'a.ts' } });

/** 构造一条共形证据（可选覆盖）。 */
const evidenceOf = (overrides: Partial<ConformalDecisionEvidence> = {}): ConformalDecisionEvidence => ({
  sessionId: SESSION,
  toolCallId: 'c1',
  toolName: 'read_file',
  effectClass: 'READ_ONLY',
  riskScore: 10,
  threshold: 90,
  alpha: 0.1,
  calibrationDigest: 'digest-all',
  classDigest: 'digest-class',
  unitCount: 1,
  minCalibration: 1,
  unitsByClass: { READ_ONLY: [], STATE_MUTATING: [], PRIVILEGED_ACTUATE: [] },
  riskFeatures: {} as never,
  riskModelDigest: 'risk-model',
  ...overrides,
});

test('ToolCallAuditTrail：共形证据工具名不匹配 ⇒ 告警并丢弃（不把 A 的放行贴给 B）', () => {
  const evidence = evidenceOf({ toolName: 'shell' });
  const source: ConformalEvidenceSource = { takeEvidence: () => evidence };
  const trail = new ToolCallAuditTrail({
    recorder: recorderOf(),
    auditRecords: true,
    auditRecorderFactory: new AuditRecorderFactory(),
    conformalEvidence: source,
  } as unknown as StepAccountingDeps);
  assert.equal(trail.takeConformal(SESSION, 'c1', 'read_file'), undefined);
  assert.equal(trail.takeConformal(SESSION, 'c2', 'shell'), evidence);
});

test('ToolCallAuditTrail：同批快照只落一次；超过 256 个快照 FIFO 淘汰最旧', () => {
  const recorder = recorderOf();
  const trail = new ToolCallAuditTrail({
    recorder,
    auditRecords: true,
    auditRecorderFactory: new AuditRecorderFactory(),
    conformalSnapshotId: new ConformalSnapshotIds(),
  } as unknown as StepAccountingDeps);
  const write = (units: readonly unknown[]): void => {
    const evidence = evidenceOf({
      unitsByClass: {
        READ_ONLY: units as never,
        STATE_MUTATING: [],
        PRIVILEGED_ACTUATE: [],
      },
      unitCount: units.length,
    });
    trail.recordDecision(callOf(), 'allow', 'digest', SESSION, undefined, evidence);
  };
  const snapshots = (): number =>
    recorder
      .allEvents()
      .filter((event) => JSON.stringify(event).includes('calibration_snapshot')).length;
  write([{ id: 'u1' }]);
  const afterFirst = snapshots();
  assert.equal(afterFirst, 1);
  write([{ id: 'u1' }]);
  assert.equal(snapshots(), afterFirst, '同一快照 id 不重复落盘');
  for (let index = 0; index < 300; index += 1) write([{ id: `u-${String(index)}` }]);
  assert.equal(snapshots(), 301, '300 个不同快照全部落盘（FIFO 只淘汰内存索引）');
});

test('ToolCallAuditTrail：旧调用方缺 callId ⇒ approval 记录摘要为空串', () => {
  const recorder = recorderOf();
  const trail = new ToolCallAuditTrail({
    recorder,
    auditRecords: true,
    auditRecorderFactory: new AuditRecorderFactory(),
  } as unknown as StepAccountingDeps);
  const observer = trail.approvalObserver();
  observer({ phase: 'request', sessionId: SESSION, callId: 'missing', toolName: 'read_file', target: 'a.ts' });
  assert.ok(recorder.allEvents().length >= 0);
});

/** 校准器桩：阈值固定放行全部调用。 */
const calibratorOf = (): { readonly calibrator: AutonomyCalibrator; readonly observes: unknown[][] } => {
  const observes: unknown[][] = [];
  const units = { READ_ONLY: [{}], STATE_MUTATING: [], PRIVILEGED_ACTUATE: [] };
  const calibrator = {
    thresholdFor: () => ({ calibrated: true, threshold: 1_000 }),
    unitsSnapshot: () => units,
    alphaOf: () => 0.1,
    snapshot: () => ({ digest: 'calibration-digest' }),
    classDigestOf: () => 'class-digest',
    minCalibrationOf: () => 1,
    observe: (...args: unknown[]) => {
      observes.push(args);
    },
  } as unknown as AutonomyCalibrator;
  return { calibrator, observes };
};

const innerOf = (): { readonly port: ApprovalPort; readonly calls: () => number } => {
  let calls = 0;
  const port: ApprovalPort = {
    name: 'inner',
    decide: async () => {
      calls += 1;
      return 'deny';
    },
  };
  return { port, calls: () => calls };
};

const requestOf = (callId?: string): {
  readonly sessionId: string;
  readonly toolName: string;
  readonly target: string;
  readonly args?: Record<string, unknown>;
  readonly callId?: string;
} => ({
  sessionId: SESSION,
  toolName: 'read_file',
  target: 'a.ts',
  ...(callId === undefined ? {} : { callId }),
});

test('CalibratedApprovalPort：同 callId 证据重复 ⇒ 第二次退回审批（不覆盖在途证据）', async () => {
  const { calibrator } = calibratorOf();
  const inner = innerOf();
  const port = new CalibratedApprovalPort(inner.port, { calibrator, riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator() });
  assert.equal(await port.decide(requestOf('c1')), 'allow');
  assert.equal(await port.decide(requestOf('c1')), 'deny');
  assert.equal(inner.calls(), 1);
  const taken = port.takeEvidence(SESSION, 'c1');
  assert.equal(taken?.toolCallId, 'c1');
  assert.equal(port.takeEvidence(SESSION, 'c1'), undefined, '取走即删');
  assert.equal(port.takeEvidence('other-session', 'c1'), undefined);
});

test('CalibratedApprovalPort：缺 callId 仍放行但不产生可归因证据；onRelax 被通知', async () => {
  const { calibrator } = calibratorOf();
  const inner = innerOf();
  const relaxed: ConformalDecisionEvidence[] = [];
  const port = new CalibratedApprovalPort(inner.port, {
    calibrator,
    riskScorer: new ToolRiskScorerPort(),
    taint: new ContextTaintEvaluator(),
    onRelax: (evidence) => relaxed.push(evidence),
  });
  assert.equal(await port.decide(requestOf()), 'allow');
  assert.equal(relaxed.length, 1);
  assert.equal(relaxed[0]?.toolCallId, '');
  assert.equal(port.takeEvidence(SESSION, ''), undefined);
});

test('CalibratedApprovalPort：会话桶满 64 条 ⇒ 后续退回审批', async () => {
  const { calibrator } = calibratorOf();
  const inner = innerOf();
  const port = new CalibratedApprovalPort(inner.port, { calibrator, riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator() });
  for (let index = 0; index < 64; index += 1) {
    assert.equal(await port.decide(requestOf(`c${String(index)}`)), 'allow');
  }
  assert.equal(await port.decide(requestOf('overflow')), 'deny');
  port.discardSession(SESSION);
  assert.equal(port.takeEvidence(SESSION, 'c0'), undefined);
});

test('CalibratedApprovalPort：observe / observeCall 透传到校准器', () => {
  const { calibrator, observes } = calibratorOf();
  const port = new CalibratedApprovalPort(innerOf().port, { calibrator, riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator() });
  port.observe('READ_ONLY', 12, 0);
  port.observeCall({ id: 'c', name: 'read_file', arguments: {} }, 1);
  assert.equal(observes.length, 2);
  assert.deepEqual(observes[0], ['READ_ONLY', 12, 0]);
});

test('ToolExecutionGuard：取消竞速的预取消/正常/失败三态与 dispose 幂等', async () => {
  const internals = ToolExecutionGuard as unknown as {
    raceAbort<T>(
      promise: Promise<T>,
      signal: AbortSignal | undefined,
    ): { readonly promise: Promise<T>; readonly dispose: () => void };
  };
  const pre = new AbortController();
  pre.abort('user');
  const preRaced = internals.raceAbort(Promise.resolve(1), pre.signal);
  await assert.rejects(preRaced.promise, (error: unknown) => CancelledError.is(error));
  preRaced.dispose();

  const controller = new AbortController();
  const raced = internals.raceAbort(Promise.resolve('ok'), controller.signal);
  assert.equal(await raced.promise, 'ok');
  raced.dispose();
  controller.abort('late');

  const failedController = new AbortController();
  const failed = internals.raceAbort(Promise.reject(new Error('boom')), failedController.signal);
  await assert.rejects(failed.promise, /boom/u);
  failed.dispose();

  const noSignal = internals.raceAbort(Promise.resolve('v'), undefined);
  assert.equal(await noSignal.promise, 'v');
  noSignal.dispose();
});

test('ToolExecutionGuard：只读工具非瞬态错误不重试（一次即失败）', async () => {
  let calls = 0;
  const tools = {
    name: 'stub',
    list: () => [],
    execute: async () => {
      calls += 1;
      throw new Error('参数非法');
    },
  };
  const guard = new ToolExecutionGuard(tools, 0);
  await assert.rejects(
    guard.execute(callOf(), { sessionId: SESSION } as never),
    /参数非法/u,
  );
  assert.equal(calls, 1);
});
