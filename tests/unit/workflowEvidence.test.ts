import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'vitest';
import { WorkflowRunLog } from '../../src/kernel/autonomy/workflowRunLog.ts';
import { WorkflowEvidence } from '../../src/kernel/autonomy/workflowRunLog/workflowEvidence.ts';
import { WorkflowStepResults } from '../../src/kernel/autonomy/workflowStepResults.ts';

const revision = 'a'.repeat(64);
const verification = {
  schemaVersion: 1, state: 'passed', source: 'turn-end', reason: 'confirmed-tests', revision,
  commandId: 'b'.repeat(64), before: revision, directory: '.', scope: 'workspace-command',
  planId: revision, attemptId: 'test-1', coverageId: 'e'.repeat(64), requiredChecks: 1, completedChecks: 1,
  counts: { runner: 'node-test', total: 1, passed: 1, failed: 0 }, exitCode: 0, truncated: false,
} as const;
const review = {
  schemaVersion: 1, required: true, coverage: 'complete', state: 'completed', reason: 'reviewed-patch',
  revision, patchId: 'c'.repeat(64), findings: 0, blocking: 0,
} as const;

test('非法通过摘要写入时降级，重放拒绝缺身份、状态矛盾、跨版本及额外字段', () => {
  const downgraded = WorkflowEvidence.of({
    verification: { ...verification, commandId: 'private' },
    review: { ...review, patchId: 'private' },
  });
  assert.equal(downgraded?.verification, 'unknown');
  assert.equal(downgraded?.review, 'unknown');
  assert.equal(downgraded?.coverage, 'unknown');
  assert.equal(downgraded?.commandId, null);
  assert.equal(downgraded?.patchId, null);
  assert.equal(JSON.stringify(downgraded).includes('private'), false);
  assert.equal(WorkflowEvidence.of({ verification: { ...verification, source: 'legacy' } })?.verification, 'unknown');
  assert.equal(WorkflowEvidence.of({ verification, review: { ...review, revision: 'd'.repeat(64) } })?.review, 'unknown');
  const valid = WorkflowEvidence.of({ verification, review });
  assert.equal(valid?.verification, 'passed');
  assert.equal(valid?.review, 'completed');
  for (const change of [
    { commandId: null }, { verifiedRevision: null }, { patchId: null }, { reviewedRevision: null },
    { reviewedRevision: 'e'.repeat(64) }, { review: 'not-needed' }, { coverage: 'unknown' },
    { review: 'skipped' }, { malicious: 'private' },
  ]) assert.throws(() => WorkflowEvidence.decode({ ...valid, ...change }));
});

test('工作流拒绝验证被拒、失败、缺必需审查及保存未知，不能用旧 done 标志放行', () => {
  const step = { id: 's', prompt: 'check' };
  const denied = { ...verification, state: 'inconclusive', reason: 'denied', attemptId: 'test-abc', planId: revision } as const;
  const result = { sessionId: 's', steps: 1, events: [], persisted: true, verificationState: 'not-run' } as const;
  for (const change of [
    { verification: { ...verification, state: 'stale' as const, reason: 'checklist-revision-changed' } },
    { verification: denied }, { verification: { ...denied, state: 'failed' as const, reason: 'failed-tests' } },
    { persisted: undefined }, { review: { ...review, state: 'skipped' as const, coverage: 'unknown' as const } },
  ]) {
    const value = WorkflowStepResults.done(step, { ...result, ...change }, Date.now());
    assert.equal(value.ok, false);
    assert.equal(value.status, 'failed');
    assert.equal(WorkflowStepResults.blackboardValueOf(value), undefined);
  }
  const omitted = WorkflowStepResults.done(step, { sessionId: 's', steps: 1, events: [] }, Date.now());
  assert.equal(omitted.ok, false);
  const evidence = WorkflowEvidence.of({ verification: denied });
  assert.ok(evidence?.blocked);
  assert.equal(evidence.attemptId, denied.attemptId);
  assert.equal(evidence.planId, revision);
  assert.equal(evidence.verificationReason, 'denied');
});

test('步骤日志旧记录仍可读，重放只提供历史证据，再派发即作废', async () => {
  const root = await mkdtemp(join(tmpdir(), 'evidence-replay-'));
  try {
    const log = new WorkflowRunLog(root);
    log.create({ steps: [{ id: 'a', prompt: 'check' }] }, 'sample', 1);
    const end = { id: 'a', status: 'done' as const, output: 'ok', durationMs: 1, steps: 1 };
    log.appendStepStart('sample', 'a', 1);
    log.appendStepEnd('sample', { ...end, attempt: 1 });
    assert.equal(WorkflowStepResults.reused(log.read('sample'), 'a')?.historicalEvidence, undefined);
    const evidence = WorkflowEvidence.of({ verification, review });
    assert.ok(evidence);
    assert.equal(JSON.stringify(evidence).includes('private'), false);
    log.appendStepStart('sample', 'a', 2);
    log.appendStepEnd('sample', { ...end, attempt: 2, evidence });
    const reused = WorkflowStepResults.reused(log.read('sample'), 'a');
    assert.deepEqual(reused?.historicalEvidence, evidence);
    assert.equal(reused?.verification, undefined);
    assert.equal(reused?.review, undefined);
    const denied = WorkflowEvidence.of({ verification: { ...verification, state: 'inconclusive', reason: 'denied' } });
    assert.ok(denied);
    assert.equal(WorkflowStepResults.reused({ ...log.read('sample'), evidence: new Map([['a', denied]]) }, 'a'), undefined);
    log.appendStepStart('sample', 'a', 3);
    assert.equal(log.read('sample').evidence?.get('a'), undefined);
    assert.equal(WorkflowStepResults.reused(log.read('sample'), 'a'), undefined);
    assert.throws(() => WorkflowEvidence.decode({ ...evidence, commandId: 'unsafe text' }));
    assert.throws(() => WorkflowEvidence.decode({ ...evidence, schemaVersion: 2 }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
