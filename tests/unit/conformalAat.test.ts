/**
 * M47 共形决策自证：单元判据。
 *
 * 钉住：
 *  1. 共形放行时**先**写 `calibration_snapshot`、**后**写带 `conformal` 的 decision；
 *  2. 快照单元可离线重算阈值，`riskScore < threshold`，决策与快照字段一致；
 *  3. 改单元/摘要/阈值/α/风险分/删快照各有独立问题码；
 *  4. `includeCalibrationUnits=false` 时复核器如实报缺失，不静默通过；
 *  5. 未开启共形放行时零新记录（M45 默认面不变）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { CalibratedApprovalPort } from '../../src/kernel/core/loop/stepCalibratedApproval/calibratedApprovalPort.ts';
import { ToolRiskScorerPort } from '../../src/kernel/security/toolRiskScorerPort.ts';
import { ContextTaintEvaluator } from '../../src/kernel/security/contextTaintEvaluator.ts';
import { AutonomyCalibrator } from '../../src/kernel/security/autonomyCalibrator.ts';
import { ConformalEvidenceBuilder } from '../../src/kernel/security/conformalEvidenceBuilder.ts';
import { ConformalSnapshotIds } from '../../src/kernel/security/conformalSnapshotIds.ts';
import { CalibrationUnitsJournal } from '../../src/kernel/security/calibrationUnitsJournal.ts';
import { AatExporter } from '../../src/kernel/receipts/aatExporter.ts';
import { ConformalAatVerifier } from '../../src/kernel/receipts/conformalAatVerifier.ts';
import { AuditRecorderFactory } from '../../src/kernel/receipts/auditRecorder/auditRecorderFactory.ts';
import type { ApprovalDecision } from '../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { AatRecord } from '../../src/contracts/ports/receipts/aat/aatRecord.ts';
import type { AuditEventPayload } from '../../src/contracts/ports/receipts/auditRecord/auditEventPayload.ts';

/** 记录调用次数的内层审批（共形放行时不应被咨询）。 */
class CountingApproval implements ApprovalPort {
  public readonly name = 'counting';
  public calls = 0;
  public constructor(private readonly answer: ApprovalDecision) {}
  public async decide(_request: ApprovalRequest): Promise<ApprovalDecision> {
    this.calls += 1;
    return this.answer;
  }
}

/** 成功返回的只读工具（数字段由测试控制）。 */
class ReadToolPort implements ToolPort {
  public readonly name = 'stub-tools';
  public list(): readonly never[] {
    return [];
  }
  public async execute(call: ToolCall): Promise<ToolResult> {
    return { callId: call.id, ok: true, output: 'ok' };
  }
}

/** 造一组 READ_ONLY 校准单元：16 个参数键 ⇒ 分数 0.2（只读 0.1 + 广度 0.1）。 */
const seedReadOnly = (port: CalibratedApprovalPort, count: number): void => {
  const args: Record<string, unknown> = { path: 'a.txt' };
  for (let index = 0; index < 15; index += 1) args[`k${String(index)}`] = index;
  const call: ToolCall = { id: 'seed', name: 'read_file', arguments: args };
  for (let index = 0; index < count; index += 1) port.observeCall(call, 0);
};

/** 跑一次共形放行，返回事件与审计记录。 */
const runRelaxed = async (
  options: { readonly enabled: boolean } = { enabled: true },
): Promise<{ readonly events: readonly unknown[]; readonly decisions: AatRecord[] }> => {
  const sessionId = options.enabled ? 'sess-m47' : 'sess-off';
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);
  recorder.sessionMeta('/workspace', 'mock');
  const inner = new CountingApproval('deny');
  const calibrator = new AutonomyCalibrator(
    { READ_ONLY: { alpha: 0.5 }, STATE_MUTATING: { alpha: 0.02 }, PRIVILEGED_ACTUATE: { alpha: 0.01 } },
    1,
  );
  const port = new CalibratedApprovalPort(inner, {
    calibrator,
    riskScorer: new ToolRiskScorerPort(),
    taint: new ContextTaintEvaluator(),
  });
  if (options.enabled) seedReadOnly(port, 30);
  const deps = {
    approvals: port,
    sandbox: new PassthroughSandbox(),
    recorder,
    sessionId,
    auditRecords: true,
    auditRecorderFactory: new AuditRecorderFactory(),
    policySnapshotHash: 'a'.repeat(64),
    tools: new ReadToolPort(),
    ...(options.enabled
      ? { calibration: port, conformalEvidence: port, conformalSnapshotId: new ConformalSnapshotIds() }
      : {}),
  } as unknown as StepRunnerDeps;
  const executor = LegacyStepBindings.tools(deps);
  await executor.run(
    [{ id: 'call-1', name: 'read_file', arguments: { path: 'a.txt' } }],
    { sessionId, workspaceRoot: '' },
  );
  const built = AatExporter.build(recorder.allEvents(), {
    agentId: 'urn:agent:test',
    agentVersion: '0.1.0',
    principal: 'user:alice',
    trustLevel: 'L1',
    idFactory: (() => {
      let sequence = 0;
      return () => `rec-${String(sequence++)}`;
    })(),
    now: new Date(Date.now() + 60_000),
  });
  return { events: recorder.allEvents(), decisions: [...built.records] };
};

/** 找带共形块的决策记录。 */
const conformalDecision = (records: readonly AatRecord[]): AatRecord => {
  const record = records.find(
    (entry) => entry.actionType === 'decision' && entry.actionDetail['conformal'] !== undefined,
  );
  assert.ok(record !== undefined, '应有带 conformal 的决策记录');
  return record;
};

/** 找校准快照记录。 */
const snapshotRecord = (records: readonly AatRecord[]): AatRecord => {
  const record = records.find(
    (entry) => entry.actionType === 'lifecycle' && entry.actionDetail['event'] === 'calibration_snapshot',
  );
  assert.ok(record !== undefined, '应有校准快照记录');
  return record;
};

/** 找校准单元 sidecar 记录。 */
const unitsRecord = (records: readonly AatRecord[]): AatRecord => {
  const record = records.find(
    (entry) => entry.actionType === 'lifecycle' && entry.actionDetail['event'] === 'calibration_units',
  );
  assert.ok(record !== undefined, '应有校准单元 sidecar 记录');
  return record;
};

/** 深拷贝 AAT 记录（JSON 合法）。 */
const cloneRecords = (records: readonly AatRecord[]): AatRecord[] =>
  JSON.parse(JSON.stringify(records)) as AatRecord[];

test('m47：放行先写快照后写决策，离线重算通过', async () => {
  const { decisions } = await runRelaxed();
  const decision = conformalDecision(decisions);
  const conformal = decision.actionDetail['conformal'] as Record<string, unknown>;
  const snapshot = snapshotRecord(decisions);
  const detail = snapshot.actionDetail;
  const units = unitsRecord(decisions);
  const unitsByClass = units.actionDetail['units_by_class'] as {
    READ_ONLY: readonly unknown[];
  };

  assert.equal(decision.actionDetail['evaluator_id'], 'tool-gate+conformal');
  assert.equal(conformal['effect_class'], 'READ_ONLY');
  assert.equal(conformal['unit_count'], 30);
  assert.equal(conformal['calibration_snapshot_id'], detail['snapshot_id']);
  assert.ok(Number(conformal['risk_score']) < Number(conformal['threshold']));
  assert.equal(unitsByClass.READ_ONLY.length, 30);
  assert.equal(units.actionDetail['snapshot_id'], detail['snapshot_id']);
  assert.equal((conformal['risk_features'] as Record<string, unknown>)['arg_keys'], 1);
  assert.match(String(conformal['risk_model_digest']), /^[0-9a-f]{64}$/u);
  // 单元不内联进快照（审计链体积与每回合重算成本解耦）。
  assert.equal(Object.hasOwn(detail, 'units'), false);
  assert.equal(Object.hasOwn(detail, 'units_by_class'), false);

  const structural = AatExporter.verify(decisions);
  assert.equal(structural.ok, true, JSON.stringify(structural.problems));
  const verdict = ConformalAatVerifier.verify(decisions);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.checkedDecisions, 1);
  assert.equal(verdict.snapshots, 1);

  // 单元 → 快照 → 决策（链序即证据时序）。
  const unitsIndex = decisions.indexOf(units);
  const snapshotIndex = decisions.indexOf(snapshot);
  const decisionIndex = decisions.indexOf(decision);
  assert.ok(unitsIndex >= 0 && snapshotIndex > unitsIndex && decisionIndex > snapshotIndex);
  const events = (await runRelaxed()).events as readonly { type: string; payload: AuditEventPayload }[];
  const auditKinds = events
    .filter((event) => event.type === 'audit')
    .map((event) => event.payload.record.kind);
  const snapshotAt = auditKinds.indexOf('calibration_snapshot');
  const decisionAt = auditKinds.indexOf('decision');
  assert.ok(snapshotAt >= 0 && decisionAt > snapshotAt, '审计链中快照先于决策');
});

test('m47：篡改单元/摘要/阈值/α/风险分/删快照均可检出', async () => {
  const { decisions } = await runRelaxed();
  const decisionIndex = decisions.findIndex(
    (record) => record.actionType === 'decision' && record.actionDetail['conformal'] !== undefined,
  );
  const snapshotIndex = decisions.findIndex(
    (record) => record.actionType === 'lifecycle' && record.actionDetail['event'] === 'calibration_snapshot',
  );
  const unitsIndex = decisions.findIndex(
    (record) => record.actionType === 'lifecycle' && record.actionDetail['event'] === 'calibration_units',
  );
  assert.ok(decisionIndex >= 0 && snapshotIndex >= 0 && unitsIndex >= 0);

  const tamperSnapshotUnit = cloneRecords(decisions);
  const unitsByClass = tamperSnapshotUnit[unitsIndex]!.actionDetail['units_by_class'] as {
    READ_ONLY: { adverse: 0 | 1 }[];
  };
  unitsByClass.READ_ONLY[0]!.adverse = 1;
  assert.ok(
    ConformalAatVerifier.verify(tamperSnapshotUnit).problems.some(
      (problem) => problem.code === 'CONFORMAL_DIGEST_MISMATCH',
    ),
  );

  const tamperThreshold = cloneRecords(decisions);
  const tamperedSnapshotDetail = { ...tamperThreshold[snapshotIndex]!.actionDetail, threshold: 0.99 };
  tamperThreshold[snapshotIndex] = { ...tamperThreshold[snapshotIndex]!, actionDetail: tamperedSnapshotDetail };
  assert.ok(
    ConformalAatVerifier.verify(tamperThreshold).problems.some(
      (problem) => problem.code === 'CONFORMAL_THRESHOLD_MISMATCH',
    ),
  );

  const tamperDecisionThreshold = cloneRecords(decisions);
  const decisionDetail = tamperDecisionThreshold[decisionIndex]!.actionDetail;
  tamperDecisionThreshold[decisionIndex] = {
    ...tamperDecisionThreshold[decisionIndex]!,
    actionDetail: {
      ...decisionDetail,
      conformal: { ...(decisionDetail['conformal'] as Record<string, unknown>), threshold: 0.99 },
    },
  };
  assert.ok(
    ConformalAatVerifier.verify(tamperDecisionThreshold).problems.some(
      (problem) => problem.code === 'CONFORMAL_THRESHOLD_MISMATCH',
    ),
  );

  const tamperAlpha = cloneRecords(decisions);
  tamperAlpha[snapshotIndex] = {
    ...tamperAlpha[snapshotIndex]!,
    actionDetail: { ...tamperAlpha[snapshotIndex]!.actionDetail, alpha: 0.01 },
  };
  assert.ok(
    ConformalAatVerifier.verify(tamperAlpha).problems.some(
      (problem) =>
        problem.code === 'CONFORMAL_THRESHOLD_MISMATCH' ||
        problem.code === 'CONFORMAL_SNAPSHOT_MISMATCH',
    ),
  );

  const tamperRisk = cloneRecords(decisions);
  const riskDetail = tamperRisk[decisionIndex]!.actionDetail;
  tamperRisk[decisionIndex] = {
    ...tamperRisk[decisionIndex]!,
    actionDetail: {
      ...riskDetail,
      conformal: { ...(riskDetail['conformal'] as Record<string, unknown>), risk_score: 0.99 },
    },
  };
  assert.ok(
    ConformalAatVerifier.verify(tamperRisk).problems.some(
      (problem) => problem.code === 'CONFORMAL_RISK_SCORE_MISMATCH',
    ),
  );

  // 特征与分数一致地改到阈值之上：复核通过算术核对，但必须报「风险分不低于阈值」。
  const tamperAbove = cloneRecords(decisions);
  const aboveDetail = tamperAbove[decisionIndex]!.actionDetail;
  const aboveConformal = aboveDetail['conformal'] as Record<string, unknown>;
  tamperAbove[decisionIndex] = {
    ...tamperAbove[decisionIndex]!,
    actionDetail: {
      ...aboveDetail,
      conformal: {
        ...aboveConformal,
        risk_score: 0.2,
        risk_features: { ...(aboveConformal['risk_features'] as Record<string, unknown>), arg_keys: 16 },
      },
    },
  };
  assert.ok(
    ConformalAatVerifier.verify(tamperAbove).problems.some(
      (problem) => problem.code === 'CONFORMAL_RISK_ABOVE_THRESHOLD',
    ),
  );

  const tamperFeatures = cloneRecords(decisions);
  const featuresDetail = tamperFeatures[decisionIndex]!.actionDetail;
  const featuresConformal = featuresDetail['conformal'] as Record<string, unknown>;
  tamperFeatures[decisionIndex] = {
    ...tamperFeatures[decisionIndex]!,
    actionDetail: {
      ...featuresDetail,
      conformal: {
        ...featuresConformal,
        risk_features: { ...(featuresConformal['risk_features'] as Record<string, unknown>), arg_keys: 16 },
      },
    },
  };
  assert.ok(
    ConformalAatVerifier.verify(tamperFeatures).problems.some(
      (problem) => problem.code === 'CONFORMAL_RISK_SCORE_MISMATCH',
    ),
  );

  const tamperModel = cloneRecords(decisions);
  const modelDetail = tamperModel[decisionIndex]!.actionDetail;
  tamperModel[decisionIndex] = {
    ...tamperModel[decisionIndex]!,
    actionDetail: {
      ...modelDetail,
      conformal: {
        ...(modelDetail['conformal'] as Record<string, unknown>),
        risk_model_digest: 'f'.repeat(64),
      },
    },
  };
  assert.ok(
    ConformalAatVerifier.verify(tamperModel).problems.some(
      (problem) => problem.code === 'CONFORMAL_RISK_MODEL_MISMATCH',
    ),
  );

  const missingSnapshot = cloneRecords(decisions).filter((_, index) => index !== snapshotIndex);
  assert.ok(
    ConformalAatVerifier.verify(missingSnapshot).problems.some(
      (problem) => problem.code === 'CONFORMAL_SNAPSHOT_MISSING',
    ),
  );
});

test('m47：非法形状/范围/越界/快照不匹配逐条报码', async () => {
  const { decisions } = await runRelaxed();
  const decisionIndex = decisions.findIndex((record) => record.actionDetail['conformal'] !== undefined);
  const snapshotIndex = decisions.findIndex(
    (record) => record.actionDetail['event'] === 'calibration_snapshot',
  );
  const unitsIndex = decisions.findIndex(
    (record) => record.actionDetail['event'] === 'calibration_units',
  );
  assert.ok(decisionIndex >= 0 && snapshotIndex >= 0 && unitsIndex >= 0);
  const codesOf = (records: readonly AatRecord[]): readonly string[] =>
    ConformalAatVerifier.verify(records).problems.map((problem) => problem.code);

  const malformedRecord = [{ ...(decisions[0] as unknown as Record<string, unknown>), actionDetail: null }];
  assert.ok(
    ConformalAatVerifier.verify(malformedRecord as unknown as readonly AatRecord[]).problems.some(
      (problem) => problem.code === 'CONFORMAL_FIELD_INVALID',
    ),
  );
  const nullRecord = [null as unknown as AatRecord];
  assert.ok(
    ConformalAatVerifier.verify(nullRecord).problems.some(
      (problem) => problem.code === 'CONFORMAL_FIELD_INVALID',
    ),
  );

  const missingBlock = cloneRecords(decisions);
  missingBlock[decisionIndex] = {
    ...missingBlock[decisionIndex]!,
    actionDetail: { ...missingBlock[decisionIndex]!.actionDetail, conformal: undefined },
  };
  assert.ok(codesOf(missingBlock).includes('CONFORMAL_FIELD_INVALID'));

  const badSnapshotShape = cloneRecords(decisions);
  badSnapshotShape[snapshotIndex] = {
    ...badSnapshotShape[snapshotIndex]!,
    actionDetail: { event: 'calibration_snapshot' },
  };
  assert.ok(codesOf(badSnapshotShape).includes('CONFORMAL_FIELD_INVALID'));

  const badSnapshotAlpha = cloneRecords(decisions);
  badSnapshotAlpha[snapshotIndex] = {
    ...badSnapshotAlpha[snapshotIndex]!,
    actionDetail: { ...badSnapshotAlpha[snapshotIndex]!.actionDetail, alpha: 0 },
  };
  assert.ok(codesOf(badSnapshotAlpha).includes('CONFORMAL_FIELD_INVALID'));

  const badUnitCount = cloneRecords(decisions);
  badUnitCount[snapshotIndex] = {
    ...badUnitCount[snapshotIndex]!,
    actionDetail: { ...badUnitCount[snapshotIndex]!.actionDetail, unit_count: 999 },
  };
  assert.ok(codesOf(badUnitCount).includes('CONFORMAL_UNITS_INVALID'));

  const badUnitScore = cloneRecords(decisions);
  const badUnitsByClass = badUnitScore[unitsIndex]!.actionDetail['units_by_class'] as {
    READ_ONLY: { score: number; adverse: 0 | 1 }[];
  };
  const badUnits = badUnitsByClass.READ_ONLY.map((unit) => ({ ...unit }));
  badUnits[0] = { ...badUnits[0]!, score: -1 };
  badUnitScore[unitsIndex] = {
    ...badUnitScore[unitsIndex]!,
    actionDetail: {
      ...badUnitScore[unitsIndex]!.actionDetail,
      units_by_class: { ...badUnitsByClass, READ_ONLY: badUnits },
    },
  };
  assert.ok(codesOf(badUnitScore).includes('CONFORMAL_UNITS_INVALID'));

  const oversizedUnits = cloneRecords(decisions);
  const oversizedDetail = oversizedUnits[unitsIndex]!.actionDetail;
  oversizedUnits[unitsIndex] = {
    ...oversizedUnits[unitsIndex]!,
    actionDetail: {
      ...oversizedDetail,
      units_by_class: {
        READ_ONLY: Array.from({ length: 65_537 }, () => ({ score: 0.1, adverse: 0 as const })),
        STATE_MUTATING: [],
        PRIVILEGED_ACTUATE: [],
      },
    },
  };
  assert.ok(codesOf(oversizedUnits).includes('CONFORMAL_UNITS_INVALID'));

  const tooFewUnits = cloneRecords(decisions);
  tooFewUnits[snapshotIndex] = {
    ...tooFewUnits[snapshotIndex]!,
    actionDetail: { ...tooFewUnits[snapshotIndex]!.actionDetail, unit_count: 0, min_calibration: 1 },
  };
  assert.ok(codesOf(tooFewUnits).includes('CONFORMAL_FIELD_INVALID'));

  const badSnapshotId = cloneRecords(decisions);
  const fakeId = 'f'.repeat(64);
  badSnapshotId[snapshotIndex] = {
    ...badSnapshotId[snapshotIndex]!,
    actionDetail: { ...badSnapshotId[snapshotIndex]!.actionDetail, snapshot_id: fakeId },
  };
  badSnapshotId[unitsIndex] = {
    ...badSnapshotId[unitsIndex]!,
    actionDetail: { ...badSnapshotId[unitsIndex]!.actionDetail, snapshot_id: fakeId },
  };
  const relabelDecision = badSnapshotId[decisionIndex]!.actionDetail;
  badSnapshotId[decisionIndex] = {
    ...badSnapshotId[decisionIndex]!,
    actionDetail: {
      ...relabelDecision,
      conformal: {
        ...(relabelDecision['conformal'] as Record<string, unknown>),
        calibration_snapshot_id: fakeId,
      },
    },
  };
  assert.ok(codesOf(badSnapshotId).includes('CONFORMAL_SNAPSHOT_MISMATCH'));

  const badEvaluator = cloneRecords(decisions);
  badEvaluator[decisionIndex] = {
    ...badEvaluator[decisionIndex]!,
    actionDetail: { ...badEvaluator[decisionIndex]!.actionDetail, evaluator_id: 'tool-gate' },
  };
  assert.ok(codesOf(badEvaluator).includes('CONFORMAL_FIELD_INVALID'));

  const badDecisionShape = cloneRecords(decisions);
  badDecisionShape[decisionIndex] = {
    ...badDecisionShape[decisionIndex]!,
    actionDetail: { ...badDecisionShape[decisionIndex]!.actionDetail, conformal: { alpha: 0.5 } },
  };
  assert.ok(codesOf(badDecisionShape).includes('CONFORMAL_FIELD_INVALID'));

  const badDecisionAlpha = cloneRecords(decisions);
  const decisionDetail = badDecisionAlpha[decisionIndex]!.actionDetail;
  badDecisionAlpha[decisionIndex] = {
    ...badDecisionAlpha[decisionIndex]!,
    actionDetail: {
      ...decisionDetail,
      conformal: { ...(decisionDetail['conformal'] as Record<string, unknown>), alpha: 0 },
    },
  };
  assert.ok(codesOf(badDecisionAlpha).includes('CONFORMAL_FIELD_INVALID'));

  const badRisk = cloneRecords(decisions);
  const riskDetail = badRisk[decisionIndex]!.actionDetail;
  badRisk[decisionIndex] = {
    ...badRisk[decisionIndex]!,
    actionDetail: {
      ...riskDetail,
      conformal: { ...(riskDetail['conformal'] as Record<string, unknown>), risk_score: -1 },
    },
  };
  assert.ok(codesOf(badRisk).includes('CONFORMAL_FIELD_INVALID'));

  const badClass = cloneRecords(decisions);
  const classDetail = badClass[decisionIndex]!.actionDetail;
  badClass[decisionIndex] = {
    ...badClass[decisionIndex]!,
    actionDetail: {
      ...classDetail,
      conformal: { ...(classDetail['conformal'] as Record<string, unknown>), effect_class: 'STATE_MUTATING' },
    },
  };
  assert.ok(codesOf(badClass).includes('CONFORMAL_SNAPSHOT_MISMATCH'));
});

test('m47：unit sidecar 全量+增量，全类摘要可重算', async () => {
  const sessionId = 'sess-delta';
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);
  recorder.sessionMeta('/workspace', 'mock');
  const inner = new CountingApproval('deny');
  const calibrator = new AutonomyCalibrator(
    { READ_ONLY: { alpha: 0.5 }, STATE_MUTATING: { alpha: 0.02 }, PRIVILEGED_ACTUATE: { alpha: 0.01 } },
    1,
  );
  const port = new CalibratedApprovalPort(inner, { calibrator, riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator() });
  seedReadOnly(port, 30);
  // 另一类也有单元：全类摘要必须覆盖它，不能只算当前类。
  port.observeCall({ id: 'shell-seed', name: 'shell', arguments: {} }, 0);
  const journal = new CalibrationUnitsJournal();
  const deps = {
    approvals: port,
    sandbox: new PassthroughSandbox(),
    recorder,
    sessionId,
    auditRecords: true,
    auditRecorderFactory: new AuditRecorderFactory(),
    policySnapshotHash: 'a'.repeat(64),
    tools: new ReadToolPort(),
    calibration: port,
    conformalEvidence: port,
    conformalSnapshotId: new ConformalSnapshotIds(),
    calibrationUnitsJournal: journal,
  } as unknown as StepRunnerDeps;
  const executor = LegacyStepBindings.tools(deps);
  await executor.run(
    [{ id: 'call-1', name: 'read_file', arguments: { path: 'a.txt' } }],
    { sessionId, workspaceRoot: '' },
  );
  await executor.run(
    [{ id: 'call-2', name: 'read_file', arguments: { path: 'a.txt' } }],
    { sessionId, workspaceRoot: '' },
  );

  const built = AatExporter.build(recorder.allEvents(), {
    agentId: 'urn:agent:test',
    agentVersion: '0.1.0',
    principal: 'user:alice',
    trustLevel: 'L1',
    idFactory: (() => {
      let sequence = 0;
      return () => `delta-${String(sequence++)}`;
    })(),
    now: new Date(Date.now() + 60_000),
  });
  const unitsEvents = built.records.filter(
    (record) => record.actionDetail['event'] === 'calibration_units',
  );
  assert.equal(unitsEvents.length, 2);
  assert.equal(unitsEvents[0]?.actionDetail['mode'], 'full');
  assert.equal(unitsEvents[1]?.actionDetail['mode'], 'delta');
  const fullUnits = unitsEvents[0]?.actionDetail['units_by_class'] as {
    PRIVILEGED_ACTUATE: readonly unknown[];
  };
  assert.equal(fullUnits.PRIVILEGED_ACTUATE.length, 1);
  const appended = unitsEvents[1]?.actionDetail['appended_by_class'] as {
    READ_ONLY?: readonly unknown[];
  };
  assert.equal(appended.READ_ONLY?.length, 1);

  const verdict = ConformalAatVerifier.verify(built.records);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.checkedDecisions, 2);
});

test('m47：快照 id 绑定全类摘要（跨类变化不得复用旧快照）', () => {
  const units = [{ score: 0.1, adverse: 0 as const }];
  const base = {
    effectClass: 'READ_ONLY' as const,
    alpha: 0.5,
    minCalibration: 1,
    units,
  };
  const first = ConformalEvidenceBuilder.snapshotId({ ...base, globalDigest: 'a'.repeat(64) });
  const second = ConformalEvidenceBuilder.snapshotId({ ...base, globalDigest: 'b'.repeat(64) });
  assert.notEqual(first, second, '全类摘要变化必须产生新快照 id');
});

test('m47：批次边界丢弃未消费证据，不跨会话误清', async () => {
  const port = new CalibratedApprovalPort(new CountingApproval('deny'), {
    riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator(),
    calibrator: new AutonomyCalibrator(
      { READ_ONLY: { alpha: 0.5 }, STATE_MUTATING: { alpha: 0.02 }, PRIVILEGED_ACTUATE: { alpha: 0.01 } },
      1,
    ),
  });
  seedReadOnly(port, 30);
  const requestOf = (sessionId: string, callId: string): ApprovalRequest => ({
    sessionId,
    callId,
    toolName: 'read_file',
    target: '',
    args: { path: 'a.txt' },
  });

  assert.equal(await port.decide(requestOf('s-discard', 'c1')), 'allow');
  assert.ok(port.takeEvidence('s-discard', 'c1') !== undefined, '未丢弃前可取到');
  assert.equal(await port.decide(requestOf('s-discard', 'c2')), 'allow');
  port.discardSession('s-discard');
  assert.equal(port.takeEvidence('s-discard', 'c2'), undefined, '批次边界应清空本会话');

  assert.equal(await port.decide(requestOf('s-keep', 'c3')), 'allow');
  port.discardSession('s-discard');
  assert.ok(port.takeEvidence('s-keep', 'c3') !== undefined, '不得误清其他会话');
});

test('m47：includeCalibrationUnits=false 如实报缺失；默认关闭面零新记录', async () => {
  const { events } = await runRelaxed();
  const withoutUnits = AatExporter.build(events as never, {
    agentId: 'urn:agent:test',
    agentVersion: '0.1.0',
    principal: 'user:alice',
    trustLevel: 'L1',
    includeCalibrationUnits: false,
    idFactory: (() => {
      let sequence = 0;
      return () => `no-units-${String(sequence++)}`;
    })(),
    now: new Date(Date.now() + 60_000),
  });
  const verdict = ConformalAatVerifier.verify(withoutUnits.records);
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.problems.some((problem) => problem.code === 'CONFORMAL_UNITS_MISSING'),
    JSON.stringify(verdict.problems),
  );

  const off = await runRelaxed({ enabled: false });
  assert.ok(
    !off.decisions.some(
      (record) => record.actionDetail['event'] === 'calibration_snapshot',
    ),
    '未开启共形放行时不应有快照',
  );
  assert.ok(
    !off.decisions.some((record) => record.actionDetail['conformal'] !== undefined),
    '未开启共形放行时不应有 conformal 块',
  );
  assert.equal(ConformalAatVerifier.verify(off.decisions).ok, true);
});

test('m47：增量链的**保留态**受预算约束（防「小包 × 多增量」的平方级物化 OOM）', () => {
  // 复现：full(4096 单元) + 1900 条各 +1 的 delta。追加总量（1900）与单类长度都远低于
  // 既有上限，但每条 delta 都物化一份「基线 + 尾部」并常驻 ⇒ Σ(4096+i) ≈ 9.6M 槽位。
  // 旧实现只按「追加量」记账 ⇒ 复核通过且内存随快照数平方增长；现在必须报 CONFORMAL_UNITS_INVALID。
  const baseUnits = 4096;
  const deltaCount = 1900;
  const unit = { score: 0.1, adverse: 0 as const };
  const recordOf = (recordId: string, actionDetail: Record<string, unknown>): AatRecord =>
    ({ recordId, actionType: 'lifecycle', actionDetail }) as unknown as AatRecord;
  const records: AatRecord[] = [
    recordOf('units:0', {
      event: 'calibration_units',
      snapshot_id: 'snap-0',
      base_snapshot_id: null,
      mode: 'full',
      units_by_class: {
        READ_ONLY: Array.from({ length: baseUnits }, () => unit),
        STATE_MUTATING: [],
        PRIVILEGED_ACTUATE: [],
      },
    }),
  ];
  for (let index = 1; index <= deltaCount; index += 1) {
    records.push(
      recordOf(`units:${String(index)}`, {
        event: 'calibration_units',
        snapshot_id: `snap-${String(index)}`,
        base_snapshot_id: `snap-${String(index - 1)}`,
        mode: 'delta',
        appended_by_class: { READ_ONLY: [unit] },
      }),
    );
  }
  const verdict = ConformalAatVerifier.verify(records);
  assert.equal(verdict.ok, false, '保留态超预算必须 fail-closed');
  assert.ok(
    verdict.problems.some(
      (problem) =>
        problem.code === 'CONFORMAL_UNITS_INVALID' && problem.detail.includes('retained units'),
    ),
    JSON.stringify(verdict.problems),
  );
});
