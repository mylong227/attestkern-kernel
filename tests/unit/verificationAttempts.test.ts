import assert from 'node:assert/strict';
import { test } from 'vitest';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { VerificationBudget } from '../../src/kernel/adapters/tool/verify/verificationBudget.ts';
import { TurnEndCompletionGate } from '../../src/kernel/adapters/tool/verify/turnEndCompletionGate.ts';
import { SelfVerifyingToolPort } from '../../src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { AttestKernel, MockModel, DenyApproval, PolicySandbox } from '../../src/index.ts';

const root = process.cwd();
const scope = { owner: 'a', root, actor: 'a', turnId: 't' };
const policy = SelfVerifyPolicy.from({ command: 'npm test', maxRunsPerSession: 4, cooldownMs: 0 });
const revision = async () => 'a'.repeat(64);
const success = { exitCode: 0, output: '', timedOut: false, truncated: false,
  confirmedTests: { total: 1, passed: 1, failed: 0, coveredPaths: ['a.ts'] } };

for (const persistent of [true, false]) {
  for (const returned of [undefined, 'older']) {
    test('验证不得认领缺号或错号成功 ' + persistent + '/' + returned, async () => {
      const budget = new VerificationBudget(Date.now, persistent ? new MemoryStorage() : undefined);
      const gate = new TurnEndCompletionGate({
        workspaceRoot: root, observeRevision: revision, budget, policy,
        runner: { run: async (...args) => {
          assert.ok(args[6]);
          assert.notEqual(returned, args[6]);
          return { ...success, ...(returned && { attemptId: returned }) };
        } },
      });
      const result = await gate.assess(scope.owner);
      assert.equal(result.verification.state, 'inconclusive');
      assert.equal(result.verification.reason, 'attempt-mismatch');
      assert.ok(result.blocker);
      const [pending] = await budget.pending(scope.owner);
      assert.ok(pending?.attemptId);
      assert.equal((await gate.assess(scope.owner)).verification.reason, 'budget-unavailable');
      await budget.reconcile(scope.owner, { run: pending.run, attemptId: pending.attemptId,
        targetId: pending.targetId, disposition: 'ended-unverified' });
      assert.deepEqual(await budget.pending(scope.owner), []);
      const extra = await budget.additional(root, policy)(scope.owner, 'npm test', async () => ({
        verification: { schemaVersion: 1, source: 'checklist', state: 'passed', reason: 'confirmed-tests',
          ...(returned && { attemptId: returned }) }, blocker: undefined,
      }));
      assert.equal(extra.verification.reason, 'attempt-mismatch');
      assert.ok(extra.blocker);
    });
  }
}

test('错号、路径不符与被撤销的写入不能产生修复收益，绑定通过只记一次', async () => {
  const rewards: boolean[] = [];
  let index = 0;
  const budget = new VerificationBudget();
  const port = new SelfVerifyingToolPort({ name: 'controlled', list: () => [],
    execute: async call => ({ callId: call.id, ok: true, output: 'ok' }) }, {
    budget, policy, workspaceRoot: root, configuredCommand: 'npm test', shouldVerify: () => true, observeRevision: revision,
    runner: { run: async (...args) => {
      index++;
      return { ...success, attemptId: index === 1 ? 'wrong' : args[6]!,
        confirmedTests: { ...success.confirmedTests, coveredPaths: [index === 2 ? 'other.ts' : 'a.ts'] } };
    } },
    processRewards: { record: async event => { rewards.push(event.passed); },
      stats: async () => assert.fail('无需读取统计'), predict: async () => 0.5 },
  });
  const read = port.verificationSource();
  for (const reason of ['attempt-mismatch', 'unproven-path-coverage', 'plan-gaps', 'confirmed-tests']) {
    const result = await port.execute({ id: reason, name: 'write_file', arguments: { path: 'a.ts', content: reason } },
      { workspaceRoot: root, sessionId: 'a', verificationTurnId: 'turn',
        ...(reason === 'plan-gaps' && { priorWritePaths: null }) });
    assert.equal(result.ok, true);
    assert.equal(read('a', root)?.reason, reason);
    if (reason === 'attempt-mismatch') {
      const [pending] = await budget.pending('a');
      assert.ok(pending?.attemptId);
      await budget.reconcile('a', { run: pending.run, attemptId: pending.attemptId,
        targetId: pending.targetId, disposition: 'ended-unverified' });
    }
  }
  assert.deepEqual(rewards, [true]);
});

test('宿主按原始尝试处理不明执行，重建、并发、旧失败和目标均不能被绕过', async () => {
  const storage = new MemoryStorage();
  const initial = new VerificationBudget(Date.now, storage);
  const kernel = await AttestKernel.create({ workspaceRoot: root, storage, approvals: new DenyApproval(),
    model: new MockModel(), sandbox: new PolicySandbox({ workspaceRoot: root }), workbench: false, receipts: false, telemetry: false });
  try {
    const first = await initial.claim(scope, policy);
    const [pending] = await kernel.verification.pending('a');
    assert.ok(pending?.attemptId);
    assert.equal(first.attemptId, pending.attemptId);
    assert.equal(pending.turnId, 't');
    assert.equal(pending.remainingRuns, 3);
    assert.deepEqual(await kernel.verification.pending('a', 'b'), []);
    assert.equal(JSON.stringify(pending).includes('npm test'), false);
    const decision = { run: 1, attemptId: pending.attemptId, targetId: pending.targetId, disposition: 'confirmed-failed' as const };
    await assert.rejects(kernel.verification.reconcile('a', { ...decision, actor: 'b' }), { code: 'CONFLICT' });
    await assert.rejects(kernel.verification.reconcile('a', { ...decision, run: 0 }), { code: 'INVALID_ARGUMENT' });
    await assert.rejects(kernel.verification.reconcile('a', { ...decision, targetId: 'bad' }), { code: 'CONFLICT' });
    await assert.rejects(kernel.verification.reconcile('a', { ...decision, attemptId: 'bad' }), { code: 'CONFLICT' });
    await assert.rejects(initial.settle(scope, 1, { schemaVersion: 1, source: 'turn-end', state: 'passed',
      reason: 'confirmed-tests' }), { code: 'CONFLICT' });
    const calls = await Promise.allSettled([kernel.verification.reconcile('a', decision), kernel.verification.reconcile('a', decision)]);
    assert.equal(calls.filter(call => call.status === 'fulfilled').length, 1);
    assert.deepEqual(await kernel.verification.pending('a'), []);
    const resumed = new VerificationBudget(Date.now, storage);
    assert.equal(await resumed.priorIssue('a'), 'previous-failure');
    assert.equal((await resumed.claim(scope, { ...policy, command: 'other' })).reason, 'budget-unavailable');
    for (const disposition of ['ended-unverified', 'not-dispatched'] as const) {
      const attempt = await resumed.claim(scope, policy);
      assert.ok(attempt.attemptId);
      await kernel.verification.reconcile('a', { ...decision, run: attempt.runs, attemptId: attempt.attemptId, disposition });
      assert.equal(await resumed.priorIssue('a'), 'previous-failure');
    }
    assert.equal((await resumed.claim(scope, policy)).runs, 4);
    assert.equal((await resumed.claim(scope, policy)).reason, 'budget-exhausted');
  } finally {
    await kernel.close();
  }
  assert.throws(() => kernel.verification.pending('a'), { code: 'NOT_READY' });
});
