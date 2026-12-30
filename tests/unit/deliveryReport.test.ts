import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';
import { DeliveryReport } from '../../src/kernel/bootstrap/deliveryReport.ts';

const result: AgentResult = { sessionId: 's', events: [], steps: 1, persisted: true, verificationState: 'not-run' };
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
