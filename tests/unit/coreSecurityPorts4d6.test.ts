/**
 * 阶段4-d-6-b 端口边界判据：core 启用态缺端口必须 fail-closed；
 * 组合根装配的五个薄委托实现与原静态口径逐位同一（零行为变更）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { ConformalDecisionEvidence } from '../../src/contracts/ports/security/conformalEvidence/conformalDecisionEvidence.ts';
import type { ApprovalRequest } from '../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { StepCtaEnforcer } from '../../src/kernel/core/loop/stepCtaEnforcer.ts';
import { StepDelegationGate } from '../../src/kernel/core/loop/stepDelegationGate.ts';
import { ToolCallAuditTrail } from '../../src/kernel/core/loop/toolCallAuditTrail.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AuditRecorderFactory } from '../../src/kernel/receipts/auditRecorder/auditRecorderFactory.ts';
import { Ed25519AgentIdentity } from '../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';
import { ContextTaint } from '../../src/kernel/security/contextTaint/contextTaint.ts';
import { TaintAttestationBuilder } from '../../src/kernel/security/taintAttestationBuilder.ts';
import { DelegationChain } from '../../src/kernel/security/delegationChain.ts';
import { ConformalEvidenceBuilder } from '../../src/kernel/security/conformalEvidenceBuilder.ts';
import { toolRiskScorer } from '../../src/kernel/security/toolRiskScorer.ts';
import {
  taintEvaluator,
  ctaAttestationBuilder,
  delegationChain,
  conformalSnapshotId,
  riskScorer,
} from '../fixtures/corePorts4d6.ts';

const notConfigured = (error: unknown): boolean =>
  error instanceof AttestError && error.code === ErrorCode.NOT_CONFIGURED;

const callOf = (name: string): ToolCall => ({ id: 'c1', name, arguments: {} });

const requestOf = (toolName: string): ApprovalRequest => ({
  sessionId: 's-4d6',
  toolName,
  target: toolName,
  args: {},
});

test('CTA 启用缺端口 fail-closed；off 档零成本不要求注入', () => {
  assert.doesNotThrow(() => new StepCtaEnforcer({ mode: 'off' }));
  assert.throws(() => new StepCtaEnforcer({ mode: 'enforce' }), notConfigured);
  assert.throws(() => new StepCtaEnforcer({ mode: 'shadow', taintEvaluator }), notConfigured);
  assert.doesNotThrow(() => new StepCtaEnforcer({
    mode: 'shadow',
    taintEvaluator,
    attestationBuilder: ctaAttestationBuilder,
  }));
});

test('携带委托令牌缺复核端口 fail-closed；无令牌与已装配路径不受影响', () => {
  const signer = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-4d6' });
  const token = DelegationChain.issueRoot({
    principal: 'local',
    agentId: 'child',
    scopes: ['read_file'],
    ttlSeconds: 3600,
    signer,
  });
  assert.equal(StepDelegationGate.denialOf(undefined, 'read_file'), undefined);
  assert.throws(() => StepDelegationGate.denialOf(token, 'read_file', signer), notConfigured);
  assert.equal(
    StepDelegationGate.denialOf(token, 'read_file', signer, undefined, undefined, undefined, delegationChain),
    undefined,
  );
});

test('共形证据缺快照 id 端口 fail-closed', () => {
  const trail = new ToolCallAuditTrail({
    recorder: new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 's-4d6'),
    auditRecords: true,
    auditRecorderFactory: new AuditRecorderFactory(),
  } as never);
  const evidence: ConformalDecisionEvidence = {
    sessionId: 's-4d6',
    toolCallId: 'c1',
    toolName: 'read_file',
    effectClass: 'READ_ONLY',
    riskScore: 0.1,
    threshold: 0.9,
    alpha: 0.05,
    calibrationDigest: 'd'.repeat(64),
    classDigest: 'c'.repeat(64),
    unitCount: 1,
    minCalibration: 1,
    unitsByClass: { READ_ONLY: [], STATE_MUTATING: [], PRIVILEGED_ACTUATE: [] },
    riskFeatures: {} as never,
    riskModelDigest: 'm'.repeat(64),
  };
  assert.throws(
    () => trail.recordDecision(callOf('read_file'), 'allow', 'digest', 's-4d6', undefined, evidence),
    notConfigured,
  );
});

test('污点/信封端口实现与静态口径逐位同一', () => {
  assert.equal(taintEvaluator.effectClassOf(callOf('shell')), ContextTaint.effectClassOf(callOf('shell')));
  assert.equal(
    taintEvaluator.needsStepUp('STATE_MUTATING', 'MIXED_TAINT'),
    ContextTaint.needsStepUp('STATE_MUTATING', 'MIXED_TAINT'),
  );
  const events: readonly SessionEvent[] = [];
  const folded = taintEvaluator.accumulator().apply(events);
  const expected = ContextTaint.accumulator().apply(events);
  assert.equal(folded.level, expected.level);
  assert.equal(folded.merkleRoot(), expected.merkleRoot());
  assert.equal(folded.systemPromptDigest(), expected.systemPromptDigest());

  const input = {
    taint: folded,
    invocationId: 'inv-1',
    parentTraceRef: 'trace-1',
    toolEffectClass: 'READ_ONLY' as const,
    now: new Date('2026-11-09T00:00:00.000Z'),
    ttlSeconds: 60,
  };
  assert.deepEqual(ctaAttestationBuilder.build(input), TaintAttestationBuilder.build(input));
});

test('委托链/快照 id/风险评分端口实现与静态口径逐位同一', () => {
  const signer = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-4d6-parity' });
  const token = DelegationChain.issueRoot({
    principal: 'local',
    agentId: 'child',
    scopes: ['read_file'],
    ttlSeconds: 3600,
    signer,
  });
  assert.deepEqual(delegationChain.verify(token, signer), DelegationChain.verify(token, signer));
  const trust = { verifierFor: () => signer };
  assert.deepEqual(
    delegationChain.verifyWithTrust(token, trust, { now: new Date('2026-11-09T00:00:00.000Z') }),
    DelegationChain.verifyWithTrust(token, trust, { now: new Date('2026-11-09T00:00:00.000Z') }),
  );
  assert.equal(delegationChain.subsetOf(['read_file'], ['read_file', 'shell']), true);

  const input = {
    effectClass: 'READ_ONLY' as const,
    alpha: 0.5,
    minCalibration: 1,
    units: [{ score: 0.1, adverse: 0 as const }],
    globalDigest: 'a'.repeat(64),
  };
  assert.equal(conformalSnapshotId.snapshotId(input), ConformalEvidenceBuilder.snapshotId(input));

  const request = requestOf('shell');
  assert.equal(riskScorer.score(request), toolRiskScorer.score(request));
  assert.deepEqual(riskScorer.featuresOf(request), toolRiskScorer.featuresOf(request));
  assert.equal(riskScorer.modelDigest(), toolRiskScorer.modelDigest());
});
