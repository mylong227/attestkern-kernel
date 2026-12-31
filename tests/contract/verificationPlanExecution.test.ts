import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { setup } from '../fixtures/verificationPlan.ts';

test('SDK 两个目录逐项审批、真实执行、同版汇总，拒绝重复充数和旧版错读', async () => {
  const { kernel, request, dispatched, approvals, attempts } = await setup();
  assert.deepEqual(dispatched, []);
  const execution = kernel.verification.execute('s', { ...request, environment: { required: true, currentId: () => 'b'.repeat(64) } });
  await assert.rejects(kernel.verification.execute('s', request), { code: 'CONFLICT' });
  await assert.rejects(kernel.runTask('do not interleave', undefined, undefined, 's'), { code: 'SESSION_BUSY' });
  await assert.rejects(kernel.resume('s', 'pending'), { code: 'SESSION_BUSY' });
  await assert.rejects(kernel.resumeSuspended('s', []), { code: 'SESSION_BUSY' });
  const result = await execution;
  assert.equal(result.state, 'passed', JSON.stringify(result));
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.completedChecks, 2);
  assert.equal(result.requiredChecks, 2);
  assert.equal(result.revision, request.revision);
  assert.equal(result.environmentId, 'b'.repeat(64));
  const review = {
    schemaVersion: 1, state: 'completed', coverage: 'complete', required: true, findings: 0, blocking: 0,
    reason: 'reviewed-patch', revision: request.revision, coverageId: result.coverageId!, patchId: 'a'.repeat(64),
  } as const;
  const confirmed = (verification: unknown, coverageId = review.coverageId) => kernel.deliveryReport({
    persisted: true, sessionId: 's', steps: 1, events: [], review: { ...review, coverageId },
    verification: verification as typeof result,
  }, { verification: true, review: true }).deliverable;
  assert.equal(confirmed(result), true);
  const plan = kernel.planVerification(request.paths);
  const delivery = { sessionId: 's', persisted: true, steps: 1, events: [], review, verification: result };
  assert.equal(kernel.deliveryReport(delivery, { plan }).deliverable, true);
  for (const altered of [
    { ...plan, checks: plan.checks.slice(0, 1) },
    { ...plan, planId: 'b'.repeat(64) },
    { ...plan, checks: plan.checks.map(check => ({ ...check, command: 'other' })) },
    { ...plan, gaps: [{ path: 'missing', reason: 'no-test-command' as const }] },
  ]) assert.equal(kernel.deliveryReport(delivery, { plan: altered }).deliverable, false);
  assert.equal(kernel.verification.forReader(result, 2), result);
  for (const version of [undefined, 1, 3]) {
    assert.throws(() => kernel.verification.forReader(result, version), { code: 'NOT_SUPPORTED' });
  }
  assert.equal(confirmed(result, 'a'.repeat(64)), false);
  assert.deepEqual(dispatched, ['left', 'right']);
  assert.deepEqual(approvals, ['left', 'right']);
  assert.equal(new Set(attempts).size, 2);
  assert.deepEqual(await kernel.verification.pending('s'), []);
  const [left, right] = result.checks!;
  assert.throws(() => kernel.verification.forReader(left!.verification, 2), { code: 'NOT_SUPPORTED' });
  assert.equal(confirmed(left!.verification, left!.verification.coverageId!), false);
  for (const altered of [
    { schemaVersion: 1 }, { revision: 'c'.repeat(64) }, { requiredChecks: 1 }, { completedChecks: 1 },
    { checks: [left] }, { checks: [left, left] }, { planId: 'c'.repeat(64) },
    { checks: [left], requiredChecks: 1, completedChecks: 1 }, { coverageId: 'e'.repeat(64) },
    { checks: [left, { ...right, directory: '../escape' }] },
    { checks: [left, { ...right, verification: { ...right!.verification, checks: [] } }] },
    { checks: [left, { ...right, directory: left!.directory }] },
    { checks: [left, { ...right, verification: { ...right!.verification, attemptId: left!.verification.attemptId } }] },
  ]) assert.equal(confirmed({ ...result, ...altered }), false);
}, 30_000);

test('上次第二项失败后先复验该目录，再在本次计划中重新执行另一项', async () => {
  const { kernel, request, dispatched, attempts } = await setup('retry');
  assert.equal((await kernel.verification.execute('s', request)).state, 'failed');
  const retried = await kernel.verification.execute('s', request);
  assert.equal(retried.state, 'passed', JSON.stringify(retried));
  assert.deepEqual(dispatched, ['left', 'right', 'right', 'left']);
  assert.equal(new Set(attempts).size, 4);
  assert.equal((await kernel.verification.execute('s', request)).reason, 'budget-exhausted');
}, 30_000);

for (const mode of ['partial', 'deny', 'exhausted', 'change'] as const) {
  test('多目录核验不完整必须拒绝 ' + mode, async () => {
    const { kernel, request, dispatched } = await setup(mode);
    const report = await kernel.verification.execute('a', request);
    assert.notEqual(report.state, 'passed');
    assert.equal(report.completedChecks, mode === 'change' ? 0 : 1, JSON.stringify(report));
    assert.equal(report.reason, { partial: 'unproven-path-coverage', deny: 'denied',
      exhausted: 'budget-exhausted', change: 'changed-before-dispatch' }[mode]);
    assert.equal(dispatched.length, mode === 'partial' ? 2 : mode === 'change' ? 0 : 1);
  }, 30_000);
}

test('预览与派发之间核对版本、缺口、环境、取消与关闭前置条件', async () => {
  const { kernel, request, approvals, root } = await setup();
  await assert.rejects(kernel.verification.execute('', request), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(kernel.verification.execute('s', request, AbortSignal.abort()));
  assert.equal((await kernel.verification.execute('s', { ...request, planId: 'other' })).reason, 'plan-changed');
  const invalid = ['../file'];
  assert.equal((await kernel.verification.execute('s', { ...request, paths: invalid,
    planId: kernel.planVerification(invalid).planId! })).reason, 'plan-gaps');
  for (const currentId of [() => undefined, () => 'untrusted', () => assert.fail('host not ready')]) {
    assert.equal((await kernel.verification.execute('s', { ...request, environment: { required: true, currentId } })).reason,
      'environment-unverified');
  }
  await writeFile(join(root, request.paths[0]!), 'changed');
  assert.equal((await kernel.verification.execute('s', request)).state, 'stale');
  assert.deepEqual(approvals, []);
  await kernel.close();
  await assert.rejects(kernel.verification.execute('s', request), { code: 'NOT_READY' });
});

test.each(['revision', 'environment'])('最后一项已结算后 %s 改变，不能交付旧验证证据', async kind => {
  const { kernel, request, root } = await setup();
  const save = kernel.storage.save.bind(kernel.storage);
  let environment = 'b'.repeat(64);
  let passed = 0;
  vi.spyOn(kernel.storage, 'save').mockImplementation(async (id, events) => {
    await save(id, events);
    if (id.startsWith('verification_budget:') && (events.at(-1)?.payload as { status?: string }).status === 'passed'
      && ++passed === 2) {
      if (kind === 'revision') await writeFile(join(root, 'left/index.cjs'), 'changed after checks');
      else environment = 'c'.repeat(64);
    }
  });
  const outcome = await kernel.verification.execute('s', {
    ...request, environment: { required: true, currentId: () => environment },
  });
  assert.equal(passed, 2);
  assert.equal(outcome.state, 'stale');
  assert.equal(outcome.reason, kind + '-changed');
});

test('派发前取消不会占额，关闭内核也会撤销排队中的核验', async () => {
  const { kernel, request, dispatched, attempts } = await setup();
  const first = kernel.verification.execute('s', request);
  kernel.cancel('user', 'other');
  kernel.cancel('user', 's');
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepEqual(await kernel.verification.pending('s'), []);
  const next = kernel.verification.execute('s', request);
  const stopped = assert.rejects(next, { name: 'AbortError' });
  await Promise.all([kernel.close(), stopped]);
  assert.deepEqual(dispatched, []);
  assert.deepEqual(attempts, []);
  assert.equal(kernel.shutdownReport().steps.drain, 'complete');
});

test('审批前后及报告返回后环境必须一致，过期报告不继续执行第二包', async () => {
  const { kernel, request, dispatched } = await setup();
  for (const change of [2, 3]) {
    let reads = 0;
    const result = await kernel.verification.execute('s' + change, {
      ...request,
      environment: { required: true, currentId: () => (++reads < change ? 'a' : 'b').repeat(64) },
    });
    assert.equal(result.state, 'stale');
    assert.equal(result.reason, change === 2 ? 'changed-before-dispatch' : 'environment-changed');
    assert.equal(result.completedChecks, 0);
    assert.deepEqual(dispatched, change === 2 ? [] : ['left']);
  }
}, 30_000);

test('关闭自验后不自动运行目录建议', async () => {
  const { kernel, request, approvals } = await setup('disabled');
  await assert.rejects(kernel.verification.execute('s', request), { code: 'NOT_CONFIGURED' });
  assert.deepEqual(approvals, []);
});
