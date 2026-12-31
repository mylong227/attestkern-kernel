import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';
import { DeliveryReport } from '../../src/kernel/bootstrap/deliveryReport.ts';
import { VerificationScope } from '../../src/foundation/verificationScope.ts';
import { WorkflowCompletion } from '../../src/foundation/workflowCompletion.ts';
import { CancelledError } from '../../src/foundation/cancelledError.ts';
import { TaskResult } from '../../src/kernel/bootstrap/taskResult.ts';
import { TaskError } from '../../src/kernel/bootstrap/taskError.ts';

const result: AgentResult = { sessionId: 's', events: [], steps: 1, persisted: true, verificationState: 'not-run' };

test('R04 真实 v1 历史夹具保持原判定，不能满足额外的目录要求', () => {
  const fixture = JSON.parse(readFileSync(new URL('../fixtures/verification/history-v1.json', import.meta.url), 'utf8')) as {
    samples: readonly (Pick<AgentResult, 'review' | 'verification' | 'verificationState' | 'persisted'> & {
      readonly report: boolean; readonly mode: string;
    })[];
  };
  assert.deepEqual(fixture.samples.map(sample => sample.report), [true, false, false]);
  for (const { report, mode, ...evidence } of fixture.samples) {
    const input = { ...result, ...evidence };
    assert.equal(DeliveryReport.of(input, { verification: true, review: true }).deliverable, report, mode);
    const check = { directory: '.', paths: ['answer.cjs'], source: 'configured',
      authorization: 'required', command: 'node --test verify.cjs' } as const;
    assert.equal(DeliveryReport.of(input, { plan: {
      schemaVersion: 1, planId: evidence.verification!.planId!, gaps: [],
      checks: [check, { ...check, directory: 'extra' }],
    } }).deliverable, false);
  }
});
const revision = 'b'.repeat(64);
const check = {
  schemaVersion: 1, source: 'turn-end', reason: 'confirmed-tests', state: 'passed',
  before: revision, revision, directory: '.', commandId: 'c'.repeat(64),
  planId: 'd'.repeat(64), attemptId: 'test-control', coverageId: 'e'.repeat(64), requiredChecks: 1, completedChecks: 1,
  scope: 'workspace-command', exitCode: 0, truncated: false,
  counts: { runner: 'node-test', passed: 2, failed: 0, total: 2 },
} as const;
const review = {
  schemaVersion: 1, state: 'completed', coverage: 'complete', required: true,
  reason: 'reviewed-patch', revision, patchId: 'a'.repeat(64), blocking: 0, findings: 0,
} as const;

const plan = {
  schemaVersion: 1, planId: check.planId, gaps: [],
  checks: [{ directory: '.', command: 'node --test', paths: ['a.js'], source: 'configured', authorization: 'required' }],
} as const;
const scope = {
  requireAudit: false, mock: false, plan: () => plan, revision: async () => revision,
};
const coverageId = VerificationScope.paths(['a.js']);
const engineering: AgentResult = {
  ...result, stopReason: 'converged', review: { ...review, coverageId },
  verification: { ...check, coverageId, commandId: VerificationScope.digest('node --test') },
  events: [{ type: 'turn_verification', id: 'check', timestamp: '', sessionId: 's', seq: 1,
    payload: { schemaVersion: 1, phase: 'returned', stopReason: 'converged',
      changes: [{ path: 'a.js', before: null, after: revision }] } }],
};

test('当前版本、计划、模型和必需审计均约束交付资格，旧轮通过不授权下一轮', async () => {
  const current = await new TaskResult(scope).project(engineering);
  assert.equal(current.deliverable, true);
  assert.equal(current.status, 'completed');
  assert.equal(current.events, current.events);
  assert.equal(current.events[0]?.payload, undefined);
  assert.ok(Object.isFrozen(current.events) && Object.isFrozen(current.events[0]));
  assert.ok(Object.isFrozen(current.review) && Object.isFrozen(current.verification?.counts));
  assert.ok(!Object.isFrozen(check.counts));
  const lateFailure = await new TaskResult(scope).project(engineering,
    new TaskError(new Error('accounting'), engineering.sessionId, engineering));
  assert.equal(lateFailure.status, 'failed');
  assert.equal(lateFailure.deliverable, false);
  assert.deepEqual(lateFailure.verification, engineering.verification);
  assert.equal(WorkflowCompletion.isIncomplete(engineering), false);
  assert.deepEqual(current.reasons, DeliveryReport.of(engineering, { plan, review: true }).reasons);
  for (const change of [
    { review }, { truncated: true }, { stopReason: 'token_budget' }, { stopReason: undefined },
    { review: { ...review, blocking: 1, coverageId } },
  ]) assert.equal((await new TaskResult(scope).project({ ...engineering, ...change })).deliverable, false);
  for (const change of [
    { mock: true }, { requireAudit: true }, { revision: async () => 'changed' },
    { plan: () => ({ ...plan, planId: 'different' }) },
    { revision: async () => Promise.reject(new Error('offline')) },
  ]) {
    assert.equal((await new TaskResult({ ...scope, ...change }).project(engineering)).deliverable, false);
  }
  const later = { ...result, events: [...engineering.events, {
    id: 'next', type: 'user' as const, sessionId: 's', timestamp: '', payload: {}, seq: 2,
  }] };
  assert.equal((await new TaskResult(scope).project(later)).deliverable, null);
});

test('有无文本、保存和强制签证组合均遵守待对账、审批、取消、失败、完成的优先级', async () => {
  const project = new TaskResult({ ...scope, requireAudit: true });
  const failure = new TaskError(new CancelledError('user'), 's', result);
  for (const persisted of [true, false]) {
    for (const signed of [true, false]) {
      for (const finalText of ['answer', undefined]) {
        const input = { ...engineering, persisted, finalText, ...(signed ? { certificateIssued: true as const } : {}) };
        const finished = await project.project(input);
        assert.equal(finished.deliverable, signed && persisted);
        assert.equal(finished.status, signed && persisted ? 'completed' : 'failed');
        const cancelled = await project.project(input, failure);
        assert.equal(cancelled.status, 'cancelled');
        assert.equal(cancelled.deliverable, false);
        const waiting = { ...input, interrupted: true };
        assert.equal((await project.project(waiting, failure)).status, 'waiting');
        const conflicts = await project.project({
          ...waiting, pendingEffects: [{ tool: 'write', callId: 'pending', digest: revision }],
        }, failure);
        assert.equal(conflicts.status, 'needs_reconciliation');
        assert.equal(conflicts.deliverable, false);
        assert.equal(conflicts.reasons.includes('not-saved'), !persisted);
        assert.equal(conflicts.reasons.includes('audit-unconfirmed'), !signed);
        assert.ok(conflicts.reasons.includes('pending-effects') && conflicts.reasons.includes('suspended'));
      }
    }
  }
});

test('未知保存、拒绝验证、检查被取消及恢复后缺失新证据均不可交付', async () => {
  const projector = new TaskResult(scope);
  const unknown = await projector.project({ ...result, persisted: undefined, certificateError: 'private' });
  assert.equal(unknown.persistence, 'unknown');
  assert.equal(unknown.status, 'failed');
  assert.ok(unknown.reasons.includes('persistence-unknown'));
  assert.doesNotMatch(JSON.stringify(unknown), /private/u);
  const denied = await projector.project({ ...result, verification: { ...check, state: 'inconclusive', reason: 'denied' } });
  assert.equal(denied.error?.code, 'PERMISSION_DENIED');
  assert.equal(denied.deliverable, false);
  const stopped = await projector.project({ ...result, verification: { ...check, state: 'cancelled' } });
  assert.equal(stopped.status, 'cancelled');
  assert.equal(stopped.error?.code, 'CANCELLED');
  const event = engineering.events[0]!;
  const resumed = await projector.project({ ...engineering, events: [event, {
    ...event, id: 'resumed', seq: 2, type: 'turn_resumed', payload: {},
  }] });
  assert.equal(resumed.deliverable, false);
  const mismatch = await projector.project({ ...engineering, events: [{
    ...event, payload: { schemaVersion: 1, phase: 'exception', changes: [] },
  }] });
  assert.equal(mismatch.deliverable, false);
  const different = { ...plan, checks: [{ ...plan.checks[0], paths: ['other.js'] }] };
  assert.equal((await new TaskResult({ ...scope, plan: () => different }).project(engineering)).deliverable, false);
  const stoppedExternally = await projector.project(result, new TaskError(
    new CancelledError({ custom: 'private-interruption' }), 's', result,
  ));
  assert.equal(stoppedExternally.status, 'cancelled');
  assert.ok(stoppedExternally.reasons.includes('cancelled'));
  assert.doesNotMatch(JSON.stringify(stoppedExternally), /private-interruption/u);
});

test('R04：历史粗粒度结果不能满足验证要求，未知版本和冒充单项的子报告不能静默放行', () => {
  assert.equal(DeliveryReport.of(result, { verification: true }).deliverable, false);
  for (const invalid of [
    { ...check, schemaVersion: 3 }, { ...check, schemaVersion: undefined },
    { ...check, state: 'future' }, { ...check, state: undefined }, { ...check, reason: ' ' },
    { ...check, source: 'external' },
    { ...check, source: 'host-check' }, { ...check, checks: [] }, { ...check, checkSetId: revision },
  ]) {
    const report = DeliveryReport.of({ ...result, verification: invalid as typeof check });
    assert.equal(report.deliverable, false, JSON.stringify(invalid));
    assert.ok(report.reasons.includes('verification-required'));
  }
});

test('只读问答可以交付，严格任务要求同版验证与完整审查', () => {
  assert.equal(DeliveryReport.of(result).exitCode, 0);
  const strict = { verification: true, review: true };
  assert.equal(DeliveryReport.of(result, strict).exitCode, 10);
  const stale = { ...result, verification: { ...check, state: 'stale' as const, reason: 'checklist-revision-changed' } };
  for (const demand of [{}, strict]) {
    const report = DeliveryReport.of(stale, demand);
    assert.equal(report.exitCode, 10);
    assert.ok(report.reasons.includes('verification-stale'));
  }
  const valid = { ...result, verification: check, review };
  assert.equal(DeliveryReport.of(valid, strict).exitCode, 0);
  assert.equal(DeliveryReport.of({ ...valid, verification: { ...check, source: 'after-write' } }, strict).exitCode, 0);
  const { commandId, ...missingCommand } = check;
  const { directory, ...missingDirectory } = check;
  const { planId, attemptId, coverageId, requiredChecks, completedChecks, ...unscoped } = check;
  assert.equal(DeliveryReport.of({ ...valid, verification: unscoped }, strict).exitCode, 10);
  for (const change of [
    { verification: { ...check, planId: revision, attemptId: 'test-a', requiredChecks: 2, completedChecks: 1 } },
    { verification: { ...unscoped, planId: revision, requiredChecks, completedChecks } },
    { verification: { ...unscoped, attemptId, coverageId, requiredChecks, completedChecks } },
    { verification: missingCommand }, { verification: missingDirectory },
    { verification: { ...check, source: 'legacy' as const } },
    { verification: { ...check, source: 'checklist' as const } },
    { verification: { ...check, reason: 'unconfirmed-output' } },
    { verification: { ...check, commandId: commandId.toUpperCase() } },
    { verification: { ...check, before: 'v', revision: 'v' }, review: { ...review, revision: 'v' } },
    { verification: { ...check, before: 'e'.repeat(64), revision: 'e'.repeat(64) } },
    { review: { ...review, patchId: 'a' } },
    { review: { ...review, state: 'not-needed' as const, reason: 'no-tracked-changes' } },
    { verification: { ...check, revision: 'stale' } },
    { review: { ...review, revision: 'stale' } },
    { review: { ...review, coverage: 'partial' as const } },
    { review: { ...review, severities: { blocker: 1, major: 0, minor: 0, nit: 0 } } },
    { verification: { ...check, scope: 'narrowed' as const } },
    { verificationState: 'unverified' as const }, { truncated: true },
  ]) assert.equal(DeliveryReport.of({ ...valid, ...change }, strict).exitCode, 10);
  assert.equal(directory, '.');
  assert.equal(DeliveryReport.of({ ...valid, review: { ...review, blocking: 1 } }, strict).exitCode, 20);
});

test('签证状态不覆盖未知保存，签证错误优先且不返回异常明文', () => {
  const unknown = DeliveryReport.of({ ...result, persisted: undefined, certificateIssued: true });
  assert.equal(unknown.persisted, null);
  assert.equal(unknown.exitCode, 50);
  assert.equal(unknown.certificate, 'issued');
  const conflict = DeliveryReport.of({ ...result, certificateIssued: true, certificateError: 'private' });
  assert.equal(conflict.certificate, 'error');
  assert.equal(JSON.stringify(conflict).includes('private'), false);
});

test('CI 优先报告未知保存和挂起，保留其他原因，不泄露工具输出和异常原文', () => {
  const denied = { ...result, verification: { ...check, state: 'inconclusive' as const, reason: 'denied' } };
  assert.equal(DeliveryReport.of(denied).exitCode, 30);
  assert.equal(DeliveryReport.of({ ...denied, interrupted: true }).exitCode, 40);
  const failure = DeliveryReport.of({
    ...denied, verificationState: 'failed', interrupted: true,
    persisted: false, persistenceError: 'sensitive-output', finalText: 'sensitive-output',
  });
  assert.equal(failure.exitCode, 50);
  assert.deepEqual(failure.reasons, ['not-saved', 'suspended', 'verification-denied', 'gate-failed']);
  assert.equal(JSON.stringify(failure).includes('sensitive-output'), false);
});
