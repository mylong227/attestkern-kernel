import assert from 'node:assert/strict';
import { test } from 'vitest';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { TurnCompletionGateFactory } from '../../src/kernel/adapters/tool/verify/turnCompletionGateFactory.ts';
import { VerificationBudget } from '../../src/kernel/adapters/tool/verify/verificationBudget.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { SelfVerifyingToolPort } from '../../src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts';
import { EvolutionVerification } from '../../src/kernel/composition/evolutionVerification.ts';
import type { TestCommandRunner } from '../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { StepRewardSample } from '../../src/contracts/ports/memory/processReward/stepRewardSample.ts';

const root = process.cwd();
const policy = SelfVerifyPolicy.from({ command: 'npm test', maxRunsPerSession: 8, cooldownMs: 0 });
const call = { id: 'w', name: 'write_file', arguments: { path: 'index.ts', content: 'verified' } };
const session = { workspaceRoot: root, sessionId: 'owner' };
const scope = { owner: session.sessionId, actor: session.sessionId, root };
const confirmed = { total: 1, passed: 1, failed: 0, coveredPaths: ['index.ts'] };
const output = { output: '', exitCode: 0, timedOut: false };
const tools = (budget: VerificationBudget, run: TestCommandRunner['run'], rewards: StepRewardSample[] = []) =>
  new SelfVerifyingToolPort({ name: 'writer', list: () => [], execute: async item => ({ callId: item.id, ok: true }) }, {
    budget, policy, workspaceRoot: root, runner: { run }, shouldVerify: () => true,
    configuredCommand: policy.command, observeRevision: async () => 'b'.repeat(64),
    processRewards: { record: async sample => { rewards.push(sample); },
      stats: async () => assert.fail(), predict: async () => 0.5 },
  });

test('不带回合 ID 的端口也不能把覆盖错误目录算成成功，保留命令级样本来源', async () => {
  const outcomes = [
    { confirmedTests: { ...confirmed, coveredPaths: ['different.ts'] } },
    { confirmedTests: confirmed, truncated: true },
    { confirmedTests: { ...confirmed, passed: 0, total: 0 } },
    { confirmedTests: { ...confirmed, failed: 1, passed: 0 } },
    { confirmedTests: { total: 1, passed: 1, failed: 0 } },
    { confirmedTests: confirmed },
  ];
  const rewards: StepRewardSample[] = [];
  const port = tools(new VerificationBudget(), async (...args) => ({
    ...output, ...outcomes.shift(), attemptId: args[6]!,
  }), rewards);
  for (let i = 0; i < 6; i++) await port.execute(call, session);
  assert.deepEqual(rewards.filter(sample => sample.passed).map(sample => sample.scope), ['command', 'verified-paths']);
  assert.equal(rewards.some(sample => !sample.passed), true);
});

test('重启的写后验证读回旧失败，无额度与无可确认账本时拒绝执行', async () => {
  const storage = new MemoryStorage();
  const budget = new VerificationBudget(Date.now, storage);
  const first = await budget.claim(scope, policy);
  assert.equal(await budget.blocker(scope.owner), '先前的验证执行仍需对账');
  const waiting = tools(budget, async () => assert.fail());
  assert.match((await waiting.execute(call, session)).output!, /预算历史/);
  const status = TurnCompletionGateFactory.of({ tools: waiting, workspaceRoot: root },
    { run: async () => assert.fail() }, budget)!;
  const blocked = await status.assess!(scope.owner);
  assert.match(blocked.blocker!, /对账/u);
  assert.equal(blocked.verification.state, 'failed');
  await budget.settle(scope, first.runs, { schemaVersion: 1, source: 'after-write', state: 'failed',
    reason: 'failed-tests', attemptId: first.attemptId! });
  assert.match((await budget.blocker(scope.owner))!, /失败/);
  const restored = tools(new VerificationBudget(Date.now, storage), async () => Promise.reject('unavailable'));
  await restored.execute(call, session);
  assert.match(restored.lastFailure(scope.owner)!, /先前的失败/);
  assert.equal((await budget.pending(scope.owner)).length, 0);
  const readFailure = Object.assign(new MemoryStorage(), { load: async () => assert.fail('storage unavailable') });
  const broken = new VerificationBudget(Date.now, readFailure);
  assert.match((await broken.blocker('x'))!, /无法核对/);
  assert.equal((await broken.claim(scope, policy)).reason, 'budget-unavailable');
  await assert.rejects(broken.settle(scope, 1, { schemaVersion: 1, source: 'turn-end', reason: 'missing', state: 'failed' }));
});

test('内存账本不淘汰未确认预占，容量满后仍能处理旧编号', async () => {
  const budget = new VerificationBudget();
  for (let i = 0; i < VerificationBudget.MAX_TRACKED_SESSIONS; i++) {
    const current = await budget.claim({ ...scope, owner: String(i) }, policy);
    assert.ok(current.attemptId);
  }
  const port = tools(budget, async () => assert.fail());
  assert.match((await port.execute(call, session)).output!, /容量不足/);
  const [row] = await budget.pending('0', session.sessionId);
  assert.ok(row?.attemptId);
  await budget.reconcile('0', { actor: scope.actor, targetId: row.targetId, attemptId: row.attemptId,
    run: row.run, disposition: 'not-dispatched' });
  assert.equal((await budget.claim({ ...scope, owner: '0' }, policy)).runs, 2);
});

test('取消、清单中断、未结算及终态保存失败不会发布虚假成功', async () => {
  const budget = new VerificationBudget();
  const ctl = new AbortController();
  const port = tools(budget, async (...args) => {
    ctl.abort();
    return { ...output, attemptId: args[6]!, confirmedTests: confirmed };
  });
  await assert.rejects(port.execute(call, { ...session, signal: ctl.signal }), { name: 'AbortError' });
  assert.deepEqual(await budget.pending(scope.owner), []);
  const extra = budget.additional(root, policy);
  await assert.rejects(extra(scope.owner, policy.command, async () => assert.fail('interrupted')), /interrupted/);
  assert.equal(await budget.priorIssue(scope.owner, true), undefined);
  const unconfirmed = await extra(scope.owner, policy.command, async () => ({ blocker: 'failed',
    verification: { schemaVersion: 1, source: 'checklist', state: 'failed', reason: 'failed-tests' } }));
  assert.equal(unconfirmed.verification.reason, 'attempt-mismatch');
  assert.equal(await budget.priorIssue(scope.owner, true), 'pending-verification');
  const store = new MemoryStorage();
  const fault = new VerificationBudget(Date.now, store);
  const samples: StepRewardSample[] = [];
  const writer = tools(fault, async (...args) => {
    store.save = async () => assert.fail('not persisted');
    return { ...output, attemptId: args[6]!, confirmedTests: confirmed };
  }, samples);
  const read = writer.verificationSource();
  await writer.execute(call, session);
  assert.equal(read(scope.owner, root)?.state, 'inconclusive');
  assert.equal((await fault.pending(scope.owner)).length, 1);
  assert.deepEqual(samples, []);
});

test('候选执行按照实际尝试编号结算，截断、超时、取消和旧号都不能作为奖励', async () => {
  const budget = new VerificationBudget();
  const ctl = new AbortController();
  const results: (boolean | undefined)[] = [];
  const inputs = [
    { timedOut: true }, { truncated: true }, { exitCode: null }, { exitCode: 3 }, { attemptId: 'old' },
  ];
  const reward = new EvolutionVerification({ run: async (...args) => ({
    ...output, attemptId: args[6]!, ...inputs.shift(),
  }) }, budget, { root, policy });
  const cycle = () => reward.cycle(scope.owner, {
    autoRun: true, budgetUsed: () => ({ generated: 0, maxCandidates: 1 }), evaluate: async () => assert.fail(),
    cycle: async () => { results.push(await reward.execute(policy.command)); return []; },
  }, { turnId: 't', signal: ctl.signal });
  for (let i = 0; i < 6; i++) await cycle();
  assert.deepEqual(results, [undefined, undefined, undefined, false, undefined, undefined]);
  const pending = await budget.pending(scope.owner, scope.owner + ':candidate');
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.run, 5);
});
