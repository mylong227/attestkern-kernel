import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import type { TestCommandRunner } from '../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { CompletionClaim } from '../../src/kernel/core/loop/turnCompletionJudge.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { TurnDiffHooks } from '../../src/kernel/adapters/diff/turnDiffHooks.ts';
import { WorkspaceRevision } from '../../src/kernel/adapters/workspace/workspaceRevision.ts';
import { VerificationBudget } from '../../src/kernel/adapters/tool/verify/verificationBudget.ts';
import { CachedToolPort } from '../../src/kernel/adapters/tool/cachedToolPort.ts';
import { VariableChannelCompose } from '../../src/kernel/subagent/variableChannelTool/variableChannelCompose.ts';
import { ToolSubset } from '../../src/kernel/subagent/toolSubset.ts';
import { SelfVerifyingToolPort } from '../../src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { TestEvidenceVerdict } from '../../src/kernel/adapters/tool/verify/testEvidenceVerdict.ts';
import { TurnCompletionGateFactory } from '../../src/kernel/adapters/tool/verify/turnCompletionGateFactory.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { TurnCompletionJudge } from '../../src/kernel/core/loop/turnCompletionJudge.ts';
import { TurnDiffTracker } from '../../src/kernel/core/turnDiffTracker.ts';

const tools: ToolPort = {
  name: 'bare', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }),
};
const selfVerify = { enabled: true, command: 'node --test', cooldownMs: 0 };
const workspaceRoot = '/scope';
const output = '# tests 2\n# pass 2\n# fail 0';
const confirmedTests = { total: 2, passed: 2, failed: 0 };
const success = { output, exitCode: 0, timedOut: false, confirmedTests };
const fail = { output: 'test failed', exitCode: 1, timedOut: false };
const recorder = (): SessionRecorder =>
  new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'sess');

test('自验端口通过多层包装后仍保留原始接收者和同一份拒绝事实', async () => {
  const provider: ToolPort = {
    ...tools,
    lastFailure: () => undefined,
    verificationSource() {
      assert.equal(this, provider);
      return () => ({ schemaVersion: 1, source: 'after-write', state: 'inconclusive', reason: 'denied' });
    },
  };
  const cache = new CachedToolPort(provider, () => 0);
  const subset = new ToolSubset(cache, new Set());
  for (const port of [provider, cache, subset, VariableChannelCompose.compose(subset, tools)]) {
    const gate = TurnCompletionGateFactory.of({ tools: port, workspaceRoot }, { run: async () => success });
    assert.equal((await gate?.assess?.('session'))?.verification.reason, 'denied');
  }
});

test('装饰器内部无自验来源时，显式启用的回合末命令仍执行一次', async () => {
  const cache = new CachedToolPort(tools, () => 0);
  for (const port of [tools, cache, new ToolSubset(tools, new Set()), new ToolSubset(cache, new Set())]) {
    let calls = 0;
    const gate = TurnCompletionGateFactory.of({ tools: port, selfVerify, workspaceRoot },
      { run: async (...args: Parameters<TestCommandRunner['run']>) => {
        assert.equal(args[1], workspaceRoot); calls++; return { ...fail, attemptId: args[6]! };
      } });
    assert.equal(gate?.kind, 'turn-end');
    assert.equal((await gate?.assess?.('sess'))?.verification.state, 'failed');
    assert.equal(calls, 1);
    assert.equal(TurnCompletionGateFactory.of({ tools: port, workspaceRoot }, { run: async () => fail }), undefined);
  }
});

test('无本轮改动时也不能吞掉旧失败或未决执行，且不能为只读回合补派命令', async () => {
  for (const issue of ['previous-failure', 'pending-verification', 'budget-unavailable'] as const) {
    for (const prior of ['failed', 'not-run'] as const) {
      const judge = new TurnCompletionJudge({
        recorder: recorder(), completionGate: {
          kind: 'turn-end', priorIssue: async () => issue,
          verify: async () => assert.fail('no changes'),
        },
      });
      const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: prior };
      await judge.judge(claim, 'sess', 1, false);
      assert.equal(claim.verification?.reason, issue);
      assert.equal(claim.verificationState, prior === 'failed' || issue === 'previous-failure' ? 'failed' : 'unverified');
    }
  }
});

test('收尾重读不能把未绑定版本的通过报告当作成功，原失败仍然阻断', async () => {
  const judge = new TurnCompletionJudge({ recorder: recorder() });
  for (const state of ['failed', 'passed'] as const) {
    const claim: CompletionClaim = {
      gated: true, reviewed: false, verificationState: 'failed',
      verification: { schemaVersion: 1, state, source: 'turn-end', reason: 'test',
        ...(state === 'failed' && { revision: 'v0', before: 'v0' }) },
    };
    const final = await judge.finalEvidence(claim);
    assert.equal(final?.state, 'stale');
    assert.equal(claim.verificationState, state === 'failed' ? 'unverified' : 'failed');
  }
});

test('强制审查对失效差异拒绝放行，只读问答不派发审查', async () => {
  for (const invalid of [true, false]) {
    const turnDiff = new TurnDiffTracker();
    if (invalid) turnDiff.invalidate('sess');
    let reviews = 0;
    const judge = new TurnCompletionJudge({
      recorder: recorder(), turnDiff, reviewBlock: true,
      reviewer: { review: async () => { reviews++; return { ok: true, findings: [], raw: '' }; } },
    });
    const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
    await judge.judge(claim, 'sess', 1, false);
    judge.review.freeze(claim, 'sess');
    assert.equal(reviews, 0);
    assert.equal(claim.review?.state, invalid ? 'skipped' : 'not-needed');
    assert.equal(claim.review?.coverage, invalid ? 'unknown' : 'complete');
    assert.equal(claim.verificationState, invalid ? 'unverified' : 'not-run');
  }
});

test('完整审查必须匹配送审内容和最终工作区，不能把部分解析当无发现', async () => {
  for (const change of ['none', 'patch', 'revision', 'partial', 'findings']) {
    let revision = 'v1';
    const turnDiff = new TurnDiffTracker();
    turnDiff.recordBaseline('sess', 'src/value.ts', 'old');
    turnDiff.noteWrite('sess', 'src/value.ts', 'new');
    const judge = new TurnCompletionJudge({
      recorder: recorder(), turnDiff, reviewBlock: true,
      reviewer: { observeRevision: async () => revision, review: async () => ({
        ok: true, raw: '', reviewer: 'dedicated-port',
        ...(change === 'partial' ? { partial: true as const } : {}),
        findings: change === 'findings' ? [
          { severity: 'major' as const, file: 'src/value.ts', issue: 'unsafe', evidence: 'bad' },
        ] : [],
      }) },
    });
    const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
    await judge.judge(claim, 'sess', 1, false);
    if (change === 'patch') turnDiff.noteWrite('sess', 'src/value.ts', 'later');
    if (change === 'revision') revision = 'v2';
    judge.review.freeze(claim, 'sess');
    await judge.review.confirm(claim);
    assert.match(claim.review?.patchId ?? '', /^[a-f0-9]{64}$/u);
    if (change === 'none') {
      assert.equal(claim.review?.state, 'completed');
      assert.equal(claim.review?.coverage, 'complete');
    } else if (change === 'findings') {
      assert.equal(claim.review?.blocking, 1);
      assert.equal(claim.review?.reviewer, 'dedicated-port');
      assert.deepEqual(claim.review?.severities, { blocker: 0, major: 1, minor: 0, nit: 0 });
      assert.equal(claim.verificationState, 'failed');
    } else {
      assert.equal(claim.review?.state, change === 'partial' ? 'partial' : 'stale');
      assert.equal(claim.verificationState, 'unverified');
    }
  }
});

test('写后至送审之前的外部修改、未建目录、缺失文件不能让旧补丁获得完整覆盖', async () => {
  const root = await mkdtemp(join(tmpdir(), 'review-identity-'));
  const observer = new WorkspaceRevision();
  try {
    for (const version of ['missing-root', 'missing-file', 'external', 'new']) {
      const turnDiff = new TurnDiffTracker();
      turnDiff.recordBaseline('sess', 'src.ts', 'old');
      turnDiff.noteWrite('sess', 'src.ts', 'new');
      if (version === 'external' || version === 'new') await writeFile(join(root, 'src.ts'), version);
      let reviews = 0;
      const target = version === 'missing-root' ? join(root, 'nonexistent') : root;
      const judge = new TurnCompletionJudge({
        recorder: recorder(), turnDiff, reviewBlock: true,
        reviewer: {
          observeRevision: (signal, postimages) => observer.observe(target, signal, postimages),
          review: async () => { reviews++; return { ok: true, findings: [], raw: '' }; },
        },
      });
      const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
      await judge.judge(claim, 'sess', 1, false);
      judge.review.freeze(claim, 'sess');
      turnDiff.reset('sess');
      await judge.review.confirm(claim);
      assert.equal(reviews, version === 'new' ? 1 : 0);
      assert.equal(claim.review?.coverage, version === 'new' ? 'complete' : 'partial');
      if (version !== 'new') assert.equal(claim.verificationState, 'unverified');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('可能已产生副作用的 Shell 退出失败或取消时也必须使差异失效', async () => {
  const turnDiff = new TurnDiffTracker();
  const hooks = new TurnDiffHooks(turnDiff, tmpdir()).hooks();
  const context = { sessionId: 'sess', target: '', toolName: 'shell', args: { command: 'node run-task.js' } };
  await hooks.pre?.(context);
  assert.equal(turnDiff.isValid('sess'), false);
  await hooks.post?.(context, { callId: 'run', ok: false, error: 'exit 1' });
  const judge = new TurnCompletionJudge({ recorder: recorder(), turnDiff, reviewBlock: true });
  const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
  await judge.judge(claim, 'sess', 1, false);
  assert.equal(claim.review?.coverage, 'unknown');
  assert.equal(claim.verificationState, 'unverified');
});

test('同一回合待办提醒后只复用同一版本的已确认结果，版本改变才复跑', async () => {
  for (const changed of [true, false]) {
    let revision = 'v1';
    let runs = 0;
    const gate = TurnCompletionGateFactory.of({
      tools, workspaceRoot, selfVerify: { ...selfVerify, maxRunsPerSession: changed ? 2 : 1 },
      observeRevision: async () => revision,
    }, { run: async (...args: Parameters<TestCommandRunner['run']>) => { runs++; return { ...success, attemptId: args[6]! }; } });
    const turnDiff = new TurnDiffTracker();
    turnDiff.invalidate('sess');
    const judge = new TurnCompletionJudge({
      recorder: recorder(), completionGate: gate, turnDiff,
      todo: { name: 'todo', snapshot: () => undefined, list: () => [{ id: 't', status: 'pending', content: 'follow up' }] },
    });
    const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
    await judge.judge(claim, 'sess', 1, false);
    if (changed) revision = 'v2';
    await judge.judge(claim, 'sess', 2, true);
    assert.equal(runs, changed ? 2 : 1);
    assert.equal(claim.verification?.state, 'passed');
    assert.equal(claim.verification?.revision, revision);
  }
});

test('回合末验证在不同闸门之间共用会话预算，冷却同步预占、其他会话不受影响', async () => {
  let now = 10;
  let runs = 0;
  const budget = new VerificationBudget(() => now);
  const gate = () => TurnCompletionGateFactory.of({
    tools, workspaceRoot, selfVerify: { ...selfVerify, cooldownMs: 100, maxRunsPerSession: 2 },
    observeRevision: async () => 'v1',
  }, { run: async (...args: Parameters<TestCommandRunner['run']>) => { runs++; return { ...success, attemptId: args[6]! }; } }, budget);
  const first = gate()?.assess?.('sess');
  assert.equal((await gate()?.assess?.('sess'))?.verification.reason, 'cooldown');
  assert.equal((await first)?.verification.state, 'passed');
  assert.equal((await gate()?.assess?.('other'))?.verification.state, 'passed');
  now += 100;
  assert.equal((await gate()?.assess?.('sess'))?.verification.state, 'passed');
  assert.equal((await gate()?.assess?.('sess'))?.verification.reason, 'budget-exhausted');
  assert.equal(runs, 3);
});

test('只有结构化失败而文字摘要缺失时，两个完成接口都保留阻断', async () => {
  const source: ToolPort = {
    ...tools, lastFailure: () => undefined,
    verificationSource: () => () => ({ schemaVersion: 1, source: 'after-write', state: 'failed', reason: 'failed-tests' }),
  };
  const gate = TurnCompletionGateFactory.of({ tools: source, workspaceRoot }, { run: async () => success });
  assert.ok((await gate?.assess?.('sess'))?.blocker);
  assert.ok(await gate?.verify('sess'));
});

test('预算预占先落盘，重建闸门和并发申请都不能超额，旧失败不因重启消失', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'budget-replay-'));
  try {
    let calls = 0;
    const gate = () => TurnCompletionGateFactory.of({
      tools, workspaceRoot, selfVerify: { ...selfVerify, maxRunsPerSession: 1 },
      observeRevision: async () => 'v1',
    }, { run: async (...args: Parameters<TestCommandRunner['run']>) => {
      calls++; return { ...fail, attemptId: args[6]! };
    } }, new VerificationBudget(Date.now, new JsonlStorage(dir)));
    const attempts = await Promise.all([gate()?.assess?.('sess'), gate()?.assess?.('sess')]);
    assert.equal(calls, 1);
    assert.equal(attempts.filter(item => item?.verification.state === 'failed').length, 1);
    assert.equal(attempts.filter(item => item?.verification.reason === 'budget-exhausted').length, 1);
    const restarted = await gate()?.assess?.('sess');
    assert.equal(restarted?.verification.previous?.state, 'failed');
    assert.equal(restarted?.verification.reason, 'budget-exhausted');
    assert.ok(restarted?.blocker);
    const otherCommand = TurnCompletionGateFactory.of({
      tools, workspaceRoot, selfVerify: { ...selfVerify, command: 'different', maxRunsPerSession: 3 },
    }, { run: async (...args: Parameters<TestCommandRunner['run']>) => { calls++; return { ...success, attemptId: args[6]! }; } }, new VerificationBudget(Date.now, new JsonlStorage(dir)));
    const different = await otherCommand?.assess?.('sess');
    assert.equal(different?.verification.previous?.state, 'failed');
    assert.ok(different?.blocker);
    assert.equal(calls, 1);
    assert.equal((await gate()?.assess?.('other'))?.verification.state, 'failed');
    assert.equal(calls, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('不能独占预算或存储记录损坏时不派发命令、不覆盖原记录', async () => {
  let calls = 0;
  const damaged = { id: 'wrong', timestamp: '', sessionId: 'wrong', type: 'system' as const, payload: {} };
  const unsafe = { name: 'test', load: async () => [damaged], save: async () => assert.fail('must not overwrite') };
  for (const store of [unsafe, { ...unsafe, withSessionLock: async <T>(_id: string, operation: () => Promise<T>) => operation() }]) {
    const gate = TurnCompletionGateFactory.of({ tools, workspaceRoot, selfVerify },
      { run: async (...args: Parameters<TestCommandRunner['run']>) => { calls++; return { ...success, attemptId: args[6]! }; } }, new VerificationBudget(Date.now, store));
    assert.equal((await gate?.assess?.('sess'))?.verification.reason, 'budget-unavailable');
  }
  assert.equal(calls, 0);
});

test('父子工具共享次数但不共享失败结论，模型在参数中伪造的父会话无效，零预算保留原因', async () => {
  const store = new MemoryStorage();
  let calls = 0;
  const port = (maxRunsPerSession: number) => new SelfVerifyingToolPort(tools, {
    policy: SelfVerifyPolicy.from({ ...selfVerify, maxRunsPerSession }), workspaceRoot,
    runner: { run: async (...args) => { calls++; return { ...fail, attemptId: args[6]! }; } },
    budget: new VerificationBudget(Date.now, store), shouldVerify: () => true, observeRevision: async () => 'v1',
  });
  const call = { id: 'c', name: 'edit', arguments: { path: 'x.ts', verificationSessionId: 'bypass' } };
  const first = port(1);
  const child = new ToolSubset(first, new Set(['edit']), 'parent');
  await child.execute(call, { sessionId: 'child', workspaceRoot });
  assert.ok(first.lastFailure('child'));
  assert.equal(first.lastFailure('parent'), undefined);
  for (const [actor, instance] of [['parent', port(1)], ['zero', port(0)]] as const) {
    const read = instance.verificationSource();
    await instance.execute(call, { sessionId: actor, workspaceRoot });
    assert.equal(read(actor, workspaceRoot)?.reason, 'budget-exhausted');
    assert.equal(read(actor, workspaceRoot)?.previous, undefined);
  }
  assert.equal(calls, 1);
});

test('强制审查只在补丁与工作区版本同时有进展时复审一次，重复阻断与取消不得放行', async () => {
  for (const mode of ['fixed', 'same', 'no-version-change', 'blocked-again', 'cancel', 'during-review']) {
    const turnDiff = new TurnDiffTracker();
    turnDiff.recordBaseline('sess', 'file.ts', 'before');
    turnDiff.noteWrite('sess', 'file.ts', 'broken');
    const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
    const controller = new AbortController();
    let version = 'v1';
    let reviews = 0;
    const session = recorder();
    session.user('最初的目标');
    session.markTurnStart();
    const goals: string[] = [];
    const judge = new TurnCompletionJudge({
      recorder: session, turnDiff, reviewBlock: true, reviewer: {
        observeRevision: async () => version,
        review: async request => {
          goals.push(request.goal);
          reviews++;
          if (reviews === 2 && mode === 'cancel') controller.abort();
          if (reviews === 2 && mode === 'during-review') version = 'v3';
          return { ok: true, raw: '', findings: reviews === 1 || mode === 'blocked-again'
            ? [{ severity: 'major' as const, file: 'file.ts', issue: 'incorrect', evidence: 'broken' }] : [] };
        },
      },
    });
    assert.equal(await judge.judge(claim, 'sess', 1, false), 'retry');
    if (mode === 'blocked-again') session.user('用户补充约束');
    if (mode !== 'same') turnDiff.noteWrite('sess', 'file.ts', 'fixed');
    if (mode !== 'no-version-change') version = 'v2';
    const followUp = judge.judge(claim, 'sess', 2, false, controller.signal);
    if (mode === 'cancel') {
      await assert.rejects(followUp);
      assert.equal(reviews, 2);
      continue;
    }
    assert.equal(await followUp, 'done');
    assert.equal(await judge.judge(claim, 'sess', 3, false), 'done');
    judge.review.freeze(claim, 'sess');
    await judge.review.confirm(claim);
    assert.equal(reviews, ['same', 'no-version-change'].includes(mode) ? 1 : 2);
    assert.equal(goals[0], '最初的目标');
    if (reviews === 2) assert.equal(goals[1], mode === 'blocked-again' ? '用户补充约束' : '最初的目标');
    if (mode === 'fixed') {
      assert.equal(claim.review?.state, 'completed');
      assert.notEqual(claim.verificationState, 'failed');
    } else if (mode === 'during-review') {
      assert.equal(claim.review?.state, 'stale');
    } else assert.equal(claim.verificationState, 'failed');
  }
});

test('多段、跨运行器和重复计数不能拼接成通过，未确认的日志不背书最终版', () => {
  const inputs = { source: 'turn-end' as const, before: 'v1', after: 'v1', narrowed: false };
  for (const tail of ['# tests 3\n# pass 2\n# fail 1', '# fail 0', 'Tests: 1 failed, 1 total']) {
    const verdict = TestEvidenceVerdict.of('node --test', output + '\n' + tail);
    assert.equal(verdict.counts.ambiguous, true);
    assert.ok(verdict.blocker());
    assert.equal(verdict.summarize(success, inputs).reason, 'ambiguous-summary');
  }
  const verdict = TestEvidenceVerdict.of('node --test', output);
  assert.equal(verdict.summarize({ output, exitCode: 0, timedOut: false }, inputs).reason, 'unconfirmed-output');
  assert.equal(verdict.summarize({ ...success, truncated: true }, inputs).reason, 'truncated');
  assert.equal(verdict.summarize({ ...success, timedOut: true }, inputs).reason, 'timeout');
  assert.equal(verdict.summarize({ ...success, exitCode: null }, inputs).reason, 'missing-exit');
  assert.equal(verdict.summarize({ ...success, confirmedTests: { ...confirmedTests, failed: 1 } }, inputs).state, 'failed');
  assert.equal(verdict.summarize(success, { ...inputs, narrowed: true }).reason, 'narrowed-command');
  assert.equal(verdict.summarize(success, { ...inputs, before: undefined }).reason, 'unobserved-revision');
  assert.equal(verdict.summarize(success, { ...inputs, after: 'v2' }).state, 'stale');
  assert.equal(verdict.summarize(success, inputs).state, 'passed');
});

test('写后验证在同一回合内透传，其他工作区以及同会话后续回合不复用', async () => {
  let runs = 0;
  const runner: TestCommandRunner = { run: async (...args) => { runs++; return { ...success, attemptId: args[6]! }; } };
  const observeRevision = async (): Promise<string> => 'v1';
  const port = new SelfVerifyingToolPort(tools, {
    policy: SelfVerifyPolicy.from(selfVerify), workspaceRoot, runner, observeRevision, shouldVerify: () => true,
  });
  const outer = new ToolSubset(new CachedToolPort(port, () => 0), new Set(['edit']));
  const setup = { tools: outer, selfVerify, workspaceRoot, observeRevision };
  const gate = TurnCompletionGateFactory.of(setup, runner);
  const other = TurnCompletionGateFactory.of({ ...setup, workspaceRoot: '/elsewhere' }, runner);
  assert.equal(gate?.kind, 'status');
  await outer.execute({ id: 'a', name: 'edit', arguments: { path: 'a.ts' } }, { sessionId: 'sess', workspaceRoot });
  assert.equal((await gate?.assess?.('sess'))?.verification.state, 'passed');
  assert.equal((await gate?.assess?.('other'))?.verification.state, 'not-run');
  assert.equal((await other?.assess?.('sess'))?.verification.state, 'not-run');
  const next = TurnCompletionGateFactory.of(setup, runner);
  assert.equal((await next?.assess?.('sess'))?.verification.state, 'not-run');
  assert.equal(runs, 1);
});

test('一次失败后仅新版本可复验，审查后的外部改动使证据过期', async () => {
  for (const changed of [true, false]) {
    let revision = 'v1';
    let runs = 0;
    const gate = TurnCompletionGateFactory.of({
      tools, selfVerify, workspaceRoot, observeRevision: async () => revision,
    }, { run: async (...args: Parameters<TestCommandRunner['run']>) => ({
      ...(++runs === 1 ? fail : success), attemptId: args[6]!,
    }) });
    const turnDiff = new TurnDiffTracker();
    turnDiff.invalidate('sess');
    const judge = new TurnCompletionJudge({ recorder: recorder(), completionGate: gate, turnDiff });
    const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
    assert.equal(await judge.judge(claim, 'sess', 1, false), 'retry');
    assert.equal(claim.verification?.state, 'failed');
    if (changed) revision = 'v2';
    assert.equal(await judge.judge(claim, 'sess', 2, false), 'done');
    assert.equal(runs, changed ? 2 : 1);
    const current = await judge.finalEvidence(claim);
    assert.equal(current?.state, changed ? 'passed' : 'failed');
    if (changed) {
      assert.equal(current?.previous?.revision, 'v1');
      revision = 'v3';
      assert.equal((await judge.finalEvidence(claim))?.state, 'stale');
      assert.equal(claim.verificationState, 'unverified');
    }
  }
});
