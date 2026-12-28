/**
 * wave7 补测 · 工具调用审计 / 校准放行 / 执行护栏。
 *
 * - `ToolCallAuditTrail`：共形证据工具名不匹配即丢弃、快照 id 去重与 FIFO 淘汰（>256）、
 *   审批请求摘要按调用编号关联；全部内存记录器，不落盘；
 * - `CalibratedApprovalPort`：证据桶溢出（同 callId / 桶满）退回审批、缺 callId 仍放行但不归因、
 *   证据取走即删、会话丢弃、observe 透传；
 * - `ToolExecutionGuard`：工具启动和等待期间取消、成功与失败清理、非瞬态错误不重试。
 *
 * 不触网、不起子进程。
 */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { setImmediate } from 'node:timers/promises';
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
import { CancelledError } from '../../../../src/foundation/cancelledError.ts';
import { AuditRecorder } from '../../../../src/kernel/receipts/auditRecorder.ts';
import { AuditRecorderFactory } from '../../../../src/kernel/receipts/auditRecorder/auditRecorderFactory.ts';
import type { ApprovalPort } from '../../../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { AutonomyCalibrationPort } from '../../../../src/contracts/ports/security/autonomyCalibrationPort.ts';
import type { ConformalDecisionEvidence } from '../../../../src/contracts/ports/security/conformalEvidence/conformalDecisionEvidence.ts';
import type { ConformalEvidenceSource } from '../../../../src/contracts/ports/security/conformalEvidence/conformalEvidenceSource.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';

const SESSION = 's-core-loop';

const recorderOf = (sessionId = SESSION): SessionRecorder =>
  new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);

const callOf = (id = 'c1', name = 'read_file'): ToolCall => ({ id, name, arguments: { path: 'a.ts' } });

const requestOf = (callId?: string): ApprovalRequest => ({
  sessionId: SESSION,
  toolName: 'read_file',
  target: 'a.ts',
  ...(callId === undefined ? {} : { callId }),
});

const trailOf = (recorder: SessionRecorder, conformalEvidence?: ConformalEvidenceSource): ToolCallAuditTrail =>
  new ToolCallAuditTrail({
    recorder,
    auditRecords: true,
    auditRecorderFactory: new AuditRecorderFactory(),
    conformalSnapshotId: new ConformalSnapshotIds(),
    conformalEvidence,
    auditPrincipal: undefined,
    policySnapshotHash: undefined,
    calibrationUnitsJournal: undefined,
  });

const evidenceOf = (overrides: Partial<ConformalDecisionEvidence> = {}): ConformalDecisionEvidence => {
  const scorer = new ToolRiskScorerPort();
  const request = requestOf('c1');
  return {
    sessionId: SESSION,
    toolCallId: 'c1',
    toolName: request.toolName,
    effectClass: 'READ_ONLY',
    riskScore: scorer.score(request),
    threshold: 90,
    alpha: 0.1,
    calibrationDigest: 'digest-all',
    classDigest: 'digest-class',
    unitCount: 1,
    minCalibration: 1,
    unitsByClass: { READ_ONLY: [{ score: 0, adverse: 0 }], STATE_MUTATING: [], PRIVILEGED_ACTUATE: [] },
    riskFeatures: scorer.featuresOf(request),
    riskModelDigest: scorer.modelDigest(),
    ...overrides,
  };
};

test('ToolCallAuditTrail：只返回工具名匹配的放行证据', () => {
  const evidence = evidenceOf({ toolName: 'shell' });
  const trail = trailOf(recorderOf(), { takeEvidence: () => evidence });
  assert.equal(trail.takeConformal(SESSION, 'c1', 'read_file'), undefined);
  assert.equal(trail.takeConformal(SESSION, 'c2', 'shell'), evidence);
});

test('ToolCallAuditTrail：同批快照去重，超过 256 个快照后按写入顺序淘汰', () => {
  const recorder = recorderOf();
  const trail = trailOf(recorder);
  const audit = AuditRecorder.fromSink(recorder);
  const evidence = evidenceOf();
  const write = (index: number): void => {
    trail.recordDecision(callOf(), 'allow', 'digest', SESSION, undefined, {
      ...evidence,
      unitsByClass: { ...evidence.unitsByClass, READ_ONLY: [{ score: index / 300, adverse: 0 }] },
    });
  };
  const snapshots = () => audit.records().map(entry => entry.record)
    .filter(record => record.kind === 'calibration_snapshot');

  write(0);
  const first = snapshots();
  assert.equal(first.length, 1);
  write(0);
  assert.equal(snapshots().length, 1);
  for (let index = 1; index < 256; index += 1) write(index);
  write(0);
  assert.equal(snapshots().length, 256, '容量内重复访问不改变写入顺序');
  write(256);
  write(1);
  assert.equal(snapshots().length, 257, '第二个快照仍在缓存中');
  write(0);
  const reloaded = snapshots();
  assert.equal(reloaded.length, 258);
  assert.equal(reloaded.at(-1)?.snapshotId, first[0]!.snapshotId, '最早的快照已淘汰，必须重新写入');
  for (let index = 257; index <= 300; index += 1) write(index);
  assert.equal(snapshots().length, 302, '301 个不同快照和一次重新写入都保留在审计链中');
});

test('ToolCallAuditTrail：审批按调用编号关联摘要，未登记或已清除时使用空串', () => {
  const recorder = recorderOf();
  const trail = trailOf(recorder);
  const observer = trail.approvalObserver();
  const call = callOf();
  const digest = trail.digestOf(call, SESSION);
  const request = { phase: 'request', sessionId: SESSION, toolName: call.name, target: 'a.ts' } as const;
  trail.rememberDigest(call.id, digest);
  observer({ ...request, callId: 'missing' });
  observer({ ...request, callId: call.id });
  trail.forgetDigest(call.id);
  observer({ ...request, callId: call.id });
  const records = AuditRecorder.fromSink(recorder).records().map(entry => entry.record);
  assert.deepEqual(
    records.filter(record => record.kind === 'approval').map(record => [record.approvalId, record.requestDigest]),
    [['ap:missing', ''], ['ap:c1', digest], ['ap:c1', '']],
  );
});

const calibratorOf = () => {
  const observes: Parameters<AutonomyCalibrationPort['observe']>[] = [];
  const calibrator: AutonomyCalibrationPort = {
    thresholdFor: () => ({ calibrated: true, threshold: 1_000, unitCount: 1 }),
    unitsSnapshot: () => ({ READ_ONLY: [{ score: 0, adverse: 0 }], STATE_MUTATING: [], PRIVILEGED_ACTUATE: [] }),
    alphaOf: () => 0.1,
    snapshot: () => ({
      digest: 'calibration-digest',
      counts: { READ_ONLY: 1, STATE_MUTATING: 0, PRIVILEGED_ACTUATE: 0 },
    }),
    classDigestOf: () => 'class-digest',
    minCalibrationOf: () => 1,
    observe: (...args) => { observes.push(args); },
  };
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

const contextOf = (signal?: AbortSignal) => ({ sessionId: SESSION, workspaceRoot: process.cwd(), signal });

const guardedTool = (execute: () => Promise<ToolResult>, timeoutMs?: number) => {
  const signals: AbortSignal[] = [];
  const guard = new ToolExecutionGuard({
    name: 'observed-tool',
    list: () => [],
    execute: (_call, context) => {
      assert.ok(context.signal);
      signals.push(context.signal);
      return execute();
    },
  }, timeoutMs);
  const onlySignal = (): AbortSignal => {
    assert.equal(signals.length, 1, '工具应只启动一次');
    return signals[0]!;
  };
  return { guard, onlySignal };
};

test('ToolExecutionGuard：工具启动时取消，返回取消原因并处理随后到达的失败', async () => {
  const controller = new AbortController();
  const pending = Promise.withResolvers<ToolResult>();
  const { guard, onlySignal } = guardedTool(() => {
    controller.abort('shutdown');
    return pending.promise;
  }, 0);
  await assert.rejects(
    guard.execute(callOf(), contextOf(controller.signal)),
    (error: unknown) => error instanceof CancelledError && error.reason === 'shutdown',
  );
  pending.reject(new Error('ECONNRESET'));
  // 等到下一轮事件循环，确保迟到的失败不会成为未处理的拒绝。
  await setImmediate();
  assert.equal(onlySignal().aborted, true);
});

test('ToolExecutionGuard：有无会话信号都向工具提供调用信号，成功后移除监听', async () => {
  const controller = new AbortController();
  for (const signal of [undefined, controller.signal]) {
    const result = { callId: 'c1', ok: true, output: 'done' };
    const { guard, onlySignal } = guardedTool(async () => result);
    assert.equal(await guard.execute(callOf(), contextOf(signal)), result);
    assert.equal(getEventListeners(onlySignal(), 'abort').length, 0);
  }
  controller.abort('late');
});

test('ToolExecutionGuard：等待中取消后清理监听，迟到的工具结果不能改变取消原因', async () => {
  const controller = new AbortController();
  const pending = Promise.withResolvers<ToolResult>();
  const { guard, onlySignal } = guardedTool(() => pending.promise, 0);
  const outcome = guard.execute(callOf(), contextOf(controller.signal));
  const signal = onlySignal();
  assert.ok(getEventListeners(signal, 'abort').length > 0);
  controller.abort('parent');
  await assert.rejects(outcome, (error: unknown) => error instanceof CancelledError && error.reason === 'parent');
  assert.equal(signal.aborted, true);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  pending.resolve({ callId: 'c1', ok: true, output: 'late' });
  await pending.promise;
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('ToolExecutionGuard：只读工具非瞬态错误原样返回，不重试且移除监听', async () => {
  const failure = new Error('参数非法');
  const { guard, onlySignal } = guardedTool(() => Promise.reject(failure), 0);
  await assert.rejects(guard.execute(callOf(), contextOf()), (error: unknown) => error === failure);
  assert.equal(getEventListeners(onlySignal(), 'abort').length, 0);
});
