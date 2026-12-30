import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { SelfVerifyingToolPort } from '../../src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts';
import { TurnCompletionGateFactory } from '../../src/kernel/adapters/tool/verify/turnCompletionGateFactory.ts';
import { LiveSessionRewindRegistry } from '../../src/kernel/core/liveSessionRewindRegistry.ts';
import { ApprovalTimeout } from '../../src/kernel/core/approvalTimeout.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { VerificationBudget } from '../../src/kernel/adapters/tool/verify/verificationBudget.ts';
import { TestEvidenceVerdict } from '../../src/kernel/adapters/tool/verify/testEvidenceVerdict.ts';
import { TurnEndCompletionGate } from '../../src/kernel/adapters/tool/verify/turnEndCompletionGate.ts';
import { EvolutionVerification } from '../../src/kernel/composition/evolutionVerification.ts';
import { LongHorizonCoordinator } from '../../src/kernel/autonomy/longHorizonCoordinator.ts';
import { TurnDiffHooks } from '../../src/kernel/adapters/diff/turnDiffHooks.ts';
import { TurnCompletionJudge, type CompletionClaim } from '../../src/kernel/core/loop/turnCompletionJudge.ts';
import { TurnDiffTracker } from '../../src/kernel/core/turnDiffTracker.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import type { TestCommandRunner } from '../../src/contracts/ports/runtime/testCommandRunner.ts';

const policy = (limit: number) => SelfVerifyPolicy.from({
  cooldownMs: 0, maxRunsPerSession: limit, command: 'primary-test', timeoutMs: 1_000,
});
const scope = { owner: 'owner', actor: 'actor', root: 'root' };
const settled = { schemaVersion: 1, state: 'inconclusive', reason: 'unavailable', source: 'turn-end' } as const;
const ledger = 'verification_budget:' + createHash('sha256').update(scope.owner).digest('hex');

test('重启后未结算的尝试必须对账，其他执行者仍可使用同一份额度', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attempt-recovery-'));
  try {
    const storage = new JsonlStorage(dir);
    const request = { ...scope, turnId: 'first' };
    const attempt = await new VerificationBudget(() => 10, storage).claim(request, policy(3));
    assert.ok(attempt.attemptId);
    const budget = new VerificationBudget(() => 900_000, new JsonlStorage(dir));
    assert.equal((await budget.claim(request, policy(3))).reason, 'budget-unavailable');
    assert.deepEqual(await storage.listSessions(), []);
    const sibling = { ...request, actor: 'sibling' };
    assert.equal((await budget.claim(sibling, policy(3))).runs, 2);
    await assert.rejects(budget.settle(sibling, 1, settled), { code: 'CONFLICT' });
    await assert.rejects(budget.settle(request, 1, settled), { code: 'CONFLICT' });
    await budget.settle(request, 1, { ...settled, attemptId: attempt.attemptId });
    await assert.rejects(budget.settle(request, 1, settled), { code: 'CONFLICT' });
    const last = await budget.claim({ ...request, turnId: 'second' }, policy(3));
    assert.equal(last.runs, 3);
    assert.notEqual(last.attemptId, attempt.attemptId);
    const rows = (await storage.load(ledger)).map(item => item.payload);
    assert.equal(rows.length, 4);
    for (const index of [0, 2]) assert.ok(JSON.stringify(rows[index]).includes(attempt.attemptId));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('持久化预算按并发占用释放容量，旧会话的已用额度不会刷新', async () => {
  const storage = new MemoryStorage();
  const budget = new VerificationBudget(() => 1_000, storage);
  await storage.save('visible', []);
  for (let i = 0; i <= VerificationBudget.MAX_TRACKED_SESSIONS; i++) {
    const request = { ...scope, owner: 'u' + i };
    const attempt = await budget.claim(request, policy(1));
    assert.equal(attempt.reason, undefined);
    await budget.settle(request, attempt.runs, { ...settled, attemptId: attempt.attemptId! });
  }
  assert.equal((await budget.claim({ ...scope, owner: 'u0' }, policy(1))).reason, 'budget-exhausted');
  assert.deepEqual(await storage.listSessions(), ['visible']);
});

test('回合末自定义命令异常、失败、超时和空用例只保留公开的失败原因', async () => {
  const marker = 'PRIVATE_ARGUMENT_FIXTURE';
  const command = 'node --test --test-name-pattern=' + marker;
  for (const mode of ['error', 'failure', 'timeout', 'empty']) {
    const gate = new TurnEndCompletionGate({
      workspaceRoot: '.', policy: SelfVerifyPolicy.from({ command }),
      runner: { run: async input => {
        assert.equal(input, command);
        if (mode === 'error') throw new Error('spawn ' + input);
        return { exitCode: mode === 'failure' ? 1 : 0, timedOut: mode === 'timeout',
          output: '# tests 0\n# pass 0\n' + input };
      } },
    });
    const result = await gate.assess('owner');
    assert.ok(result.blocker);
    assert.equal(JSON.stringify(result).includes(marker), false);
  }
});

for (const scenario of ['one-slot', 'both', 'zero-tests', 'repair-extra', 'repair-exhausted', 'new-failure', 'stale-primary', 'next-turn']) {
  test('长任务的额外验证共用额度、保留主结果且不泄露命令 ' + scenario, async () => {
    const root = await mkdtemp(join(tmpdir(), 'checklist-budget-'));
    try {
      const marker = 'PRIVATE_ARGUMENT_FIXTURE';
      const command = 'extra-test --marker=' + marker;
      const storage = new MemoryStorage();
      const budget = new VerificationBudget(() => 100, storage);
      const calls: string[] = [];
      let revision = 'a'.repeat(64);
      const runner: TestCommandRunner = {
        run: async (cmd, _cwd, _timeout, _bytes, _sid, _signal, attemptId) => {
          calls.push(cmd);
          if (scenario === 'stale-primary') revision = 'b'.repeat(64);
          if (cmd === command && (((scenario.startsWith('repair-') || scenario === 'next-turn') && calls.length === 2)
            || (scenario === 'new-failure' && calls.length === 4))) {
            return { exitCode: 1, timedOut: false, attemptId: attemptId!, output: cmd };
          }
          const total = scenario === 'zero-tests' && cmd === command ? 0 : 1;
          return { exitCode: 0, timedOut: false, truncated: false, attemptId: attemptId!,
            output: '# tests ' + total + '\n# pass ' + total + '\n# fail 0',
            confirmedTests: { total, passed: total, failed: 0 } };
        },
      };
      const observeRevision = async () => revision;
      const limit = scenario === 'one-slot' ? 1 : scenario === 'repair-exhausted' ? 3
        : scenario === 'repair-extra' || scenario === 'new-failure' ? 6 : 2;
      const inner = new TurnEndCompletionGate({
        workspaceRoot: root, runner, observeRevision, budget, policy: policy(limit),
      });
      const coordinator = new LongHorizonCoordinator({
        workspaceRoot: root, verificationRunner: runner, observeRevision,
        env: { ATTESTKERN_LONG_HORIZON: '1', ATTESTKERN_LONG_HORIZON_TASK: 'probe', ATTESTKERN_LONG_HORIZON_VERIFY: command },
        evidence: {
          commandId: cmd => TestEvidenceVerdict.commandId(cmd),
          assess: (out, before, after) => {
            const verdict = TestEvidenceVerdict.of(out.command, out.output);
            return { verification: verdict.summarize(out, { source: 'turn-end', before, after, narrowed: false }),
              blocker: verdict.blocker() };
          },
        },
      });
      const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'owner');
      coordinator.begin('test', recorder, 'owner');
      const gate = coordinator.checklistFor('owner', inner)!;
      if (scenario === 'stale-primary' || scenario === 'next-turn') {
        const first = await gate.assess!('owner', undefined, { id: 'first' });
        if (scenario === 'stale-primary') {
          assert.equal(first.verification.state, 'stale');
          assert.deepEqual(calls, ['primary-test']);
        } else {
          assert.equal(first.verification.state, 'failed');
          const history = await storage.load(ledger);
          const judge = new TurnCompletionJudge({ recorder, completionGate: gate, turnDiff: new TurnDiffTracker() });
          for (const owner of ['owner', 'other']) {
            const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
            assert.equal(await judge.judge(claim, owner, 1, false), 'done');
            assert.equal(claim.verificationState, owner === 'owner' ? 'failed' : 'not-run');
            const evidence = await judge.finalEvidence(claim);
            assert.equal(evidence?.state, 'not-run');
            assert.equal(evidence?.reason, owner === 'owner' ? 'previous-failure' : 'no-current-evidence');
          }
          assert.deepEqual(await storage.load(ledger), history);
          const retry = await gate.assess!('owner', undefined, { id: 'next' });
          assert.equal(retry.verification.reason, 'budget-exhausted');
          assert.ok(retry.blocker);
          assert.deepEqual(calls, ['primary-test', command]);
        }
        return;
      }
      if (limit > 2) {
        const turnDiff = new TurnDiffTracker();
        turnDiff.invalidate('owner');
        const judge = new TurnCompletionJudge({ recorder, completionGate: gate, turnDiff });
        const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
        const repair = scenario.startsWith('repair-');
        if (repair) assert.equal(await judge.judge(claim, 'owner', 1, false), 'retry');
        else assert.equal((await gate.assess!('owner')).verification.state, 'passed');
        revision = 'b'.repeat(64);
        if (repair) assert.equal(await judge.judge(claim, 'owner', 2, false), 'done');
        const next = repair ? await judge.finalEvidence(claim) : (await gate.assess!('owner')).verification;
        assert.deepEqual(calls, ['primary-test', command, 'primary-test', command].slice(0, limit));
        assert.equal(next?.remainingRuns, limit - calls.length);
        assert.equal(next?.state, scenario === 'repair-exhausted' ? 'not-run'
          : scenario === 'new-failure' ? 'failed' : 'passed');
        if (scenario === 'repair-extra') {
          assert.equal(next?.previous?.commandId, TestEvidenceVerdict.commandId(command));
          assert.equal(next?.commandId, TestEvidenceVerdict.commandId('primary-test'));
          assert.notEqual(claim.verificationState, 'failed');
        } else if (repair) assert.equal(claim.verificationState, 'failed');
        const records = await storage.load(ledger);
        assert.equal(records.length, calls.length * 2);
        assert.equal(JSON.stringify([next, recorder.allEvents(), records]).includes(marker), false);
        return;
      }
      const result = await gate.assess!('owner', undefined, {
        id: 'turn', bind: summary => {
          assert.equal(summary.commandId, TestEvidenceVerdict.commandId('primary-test'));
          return summary;
        },
      });
      assert.deepEqual(calls, scenario === 'one-slot' ? ['primary-test'] : ['primary-test', command]);
      assert.equal(result.verification.remainingRuns, 0);
      if (scenario === 'both') {
        assert.equal(result.verification.state, 'passed');
        assert.equal(result.verification.commandId, TestEvidenceVerdict.commandId('primary-test'));
      } else {
        assert.notEqual(result.verification.state, 'passed');
        assert.ok(result.blocker);
      }
      const records = await storage.load(ledger);
      assert.equal(records.length, calls.length * 2);
      for (const item of records) assert.match(JSON.stringify(item.payload), /"turnId":"turn"/u);
      const scripts = await Promise.all(['init.cmd', 'init.sh', 'features.json'].map(name => readFile(join(root, '.attestkern/tasks/probe', name), 'utf8')));
      assert.equal(JSON.stringify([scripts, recorder.allEvents(), result, records]).includes(marker), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('候选代码验证无归属、取消和超额时不派发，明确拒绝释放预占', async () => {
  const storage = new MemoryStorage();
  const budget = new VerificationBudget(() => 100, storage);
  const calls: string[] = [];
  const reward = new EvolutionVerification({ run: async (_command, _root, _timeout, _limit, owner, signal, attempt) => {
    calls.push(owner);
    assert.ok(attempt && signal);
    if (calls.length === 1) throw new Error('denied');
    return { timedOut: false, output: '', exitCode: 0, attemptId: attempt };
  } }, budget, { root: 'root', policy: policy(2) });
  const results: (boolean | undefined)[] = [];
  const run = (signal: AbortSignal) => reward.cycle(scope.owner, {
    autoRun: true, budgetUsed: () => ({ generated: 0, maxCandidates: 1 }), evaluate: async () => assert.fail(),
    cycle: async () => { results.push(await reward.execute('candidate')); return []; },
  }, { turnId: 'turn', signal });
  assert.equal(await reward.execute('candidate'), undefined);
  await run(AbortSignal.abort());
  const controller = new AbortController();
  await assert.rejects(run(controller.signal), /denied/u);
  await run(controller.signal);
  await run(controller.signal);
  assert.deepEqual(calls, ['owner', 'owner']);
  assert.deepEqual(results, [undefined, true, undefined]);
  assert.equal((await budget.claim(scope, policy(2))).reason, 'budget-exhausted');
});

test('同一回合两次写之间的外部修改不能计为工具写入', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ownership-'));
  try {
    const tracker = new TurnDiffTracker();
    const hooks = new TurnDiffHooks(tracker, root).hooks();
    const context = { sessionId: 'owner', target: '', toolName: 'write_file', args: { path: 'a.txt', content: 'agent' } };
    await hooks.pre?.(context);
    await writeFile(join(root, 'a.txt'), 'agent');
    await hooks.post?.(context, { callId: 'first', ok: true });
    assert.equal(tracker.changes('owner')?.length, 1);
    await writeFile(join(root, 'a.txt'), 'manual');
    await hooks.pre?.(context);
    assert.equal(tracker.changes('owner'), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('确认只用一次，过期和时钟回退都会拒绝', () => {
  let now = 100;
  const registry = new LiveSessionRewindRegistry(undefined, () => now);
  registry.rememberRollbackPreview('s', 'key', 'proof');
  assert.equal(registry.consumeRollbackPreview('s', 'key'), 'proof');
  assert.equal(registry.consumeRollbackPreview('s', 'key'), null);
  registry.rememberRollbackPreview('s', 'key', 'proof');
  now += ApprovalTimeout.DEFAULT_MS;
  assert.equal(registry.consumeRollbackPreview('s', 'key'), null);
  registry.rememberRollbackPreview('s', 'key', 'proof');
  now -= 1;
  assert.equal(registry.consumeRollbackPreview('s', 'key'), null);
});

test('不可将同一次执行的成功结论换绑到其他单文件计划', () => {
  const command = 'primary-test';
  const verdict = TestEvidenceVerdict.of(command, '# tests 1\n# pass 1\n# fail 0');
  const outcome = verdict.summarize({
    output: '', attemptId: 'first', exitCode: 0, timedOut: false,
    confirmedTests: { total: 1, passed: 1, failed: 0, coveredPaths: ['a.js'] },
  }, { source: 'after-write', before: 'v', after: 'v', narrowed: false });
  const plan = (name: string) => ({
    planId: TestEvidenceVerdict.commandId(name), schemaVersion: 1, gaps: [],
    checks: [{ directory: '.', source: 'configured', authorization: 'required', paths: [name], command }],
  } as const);
  const first = TestEvidenceVerdict.bind(outcome, plan('a.js'));
  assert.equal(first.state, 'passed');
  const switched = TestEvidenceVerdict.bind(first, plan('b.js'));
  assert.equal(switched.state, 'inconclusive');
  assert.equal(switched.planId, first.planId);
  assert.equal(switched.reason, 'plan-changed');
});

test('长驻工具实例释放回合视图，已保存的失败不能因此清除', async () => {
  const budget = new VerificationBudget(() => 1_000, new MemoryStorage());
  const root = process.cwd();
  let count = 0;
  const runner: TestCommandRunner = {
    run: async (...args) => { count++; return { exitCode: 1, output: 'failed', timedOut: false, attemptId: args[6]! }; },
  };
  const port = new SelfVerifyingToolPort({
    name: 'fixture', list: () => [], execute: async call => ({ callId: call.id, ok: true }),
  }, { budget, policy: policy(1), workspaceRoot: root, configuredCommand: 'primary-test', runner, shouldVerify: () => true });
  for (let index = 0; index <= SelfVerifyingToolPort.MAX_TRACKED_SESSIONS; index++) {
    const sessionId = 'test-' + index;
    await port.execute({ id: 'write', name: 'edit', arguments: { path: 'src/index.ts' } }, { sessionId, workspaceRoot: root });
    port.releaseVerification(sessionId);
  }
  assert.equal(count, SelfVerifyingToolPort.MAX_TRACKED_SESSIONS + 1);
  const restored = TurnCompletionGateFactory.of({ tools: port, workspaceRoot: root }, runner, budget);
  const result = await restored?.assess?.('test-0');
  assert.equal(result?.verification.state, 'failed');
  assert.ok(result?.blocker);
});
