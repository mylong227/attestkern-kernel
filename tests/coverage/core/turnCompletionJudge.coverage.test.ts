/**
 * 覆盖率补测（域 D / core）：`TurnCompletionJudge`。
 *
 * 覆盖目标：
 *  - 证据下限（有工具调用但全失败 ⇒ unverified）与结论引用缺失（⇒ unverified）；
 *  - 完成闸门的 `status` / `turn-end` 触发条件（含 `isValid()===false` 的失效口径）；
 *  - 失败摘要回灌、同签名 VRR-Stop、放行后清除签名；
 *  - 独立审查的 blocker/major 阻断、advisory 留痕、不可解析与异常降级、取消穿透；
 *  - 未完成待办纠偏（决策点/普通两类文案）与「已纠偏过」的放行；
 *  - 二次宣告（`claim.gated`）只放行并如实记 unverified。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { CompletionGate } from '../../../src/contracts/ports/runtime/completionGate/completionGate.ts';
import type { ReviewPort } from '../../../src/contracts/ports/tool/review.ts';
import type { ReviewReport } from '../../../src/contracts/ports/tool/review.ts';
import type { TodoItem } from '../../../src/contracts/ports/runtime/todo/todoItem.ts';
import type { TodoPort } from '../../../src/contracts/ports/runtime/todo/todoPort.ts';
import type { TurnDiffTrackerPort } from '../../../src/contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import { AppendOnlyEventLog } from '../../../src/kernel/core/appendOnlyEventLog.ts';
import { CancelledError } from '../../../src/kernel/core/loop/cancelledError.ts';
import { TurnCompletionJudge } from '../../../src/kernel/core/loop/turnCompletionJudge.ts';
import { SessionRecorder } from '../../../src/kernel/composition/sessionRecorder.ts';
import { TurnFailureLedger } from '../../../src/kernel/core/turnFailureLedger.ts';
import { TokenBudgetExceededError } from '../../../src/kernel/core/turn/tokenBudgetExceededError.ts';
import { SilentEventPort } from '../../../src/kernel/adapters/event/silentEventPort.ts';
import type { CompletionClaim } from '../../../src/kernel/core/loop/turnCompletionJudge.ts';

/** 固定结论的完成闸门。 */
class StubGate implements CompletionGate {
  public readonly kind: 'status' | 'turn-end';
  public calls = 0;
  private readonly answer: string | undefined;

  public constructor(kind: 'status' | 'turn-end', answer: string | undefined) {
    this.kind = kind;
    this.answer = answer;
  }

  public async verify(): Promise<string | undefined> {
    this.calls += 1;
    return this.answer;
  }
}

/** 可编程变更追踪器。 */
class StubTurnDiff implements TurnDiffTrackerPort {
  public changed = 0;
  public valid: boolean | undefined = true;
  public diff: string | undefined = 'diff --git a/src/a.ts b/src/a.ts';

  public hasBaseline(): boolean {
    return false;
  }

  public recordBaseline(): void {}

  public noteWrite(): void {}

  public invalidate(): void {}

  public changedCount(): number {
    return this.changed;
  }

  public isValid(): boolean {
    return this.valid === true;
  }

  public getUnifiedDiff(): string | undefined {
    return this.diff;
  }

  public reset(): void {}
}

/** 可编程审查器。 */
class StubReviewer implements ReviewPort {
  public report: ReviewReport | undefined;
  public error: unknown;
  public calls = 0;

  public async review(): Promise<ReviewReport> {
    this.calls += 1;
    if (this.error !== undefined) throw this.error;
    return this.report ?? { ok: true, findings: [], raw: '' };
  }
}

/** 可编程待办端口。 */
class StubTodo implements TodoPort {
  public readonly name = 'stub-todo';
  public items: readonly TodoItem[] = [];
  public snapshot(): void {}
  public list(): readonly TodoItem[] {
    return this.items;
  }
}

/** 新记录器（只落内存日志，不广播）。 */
const recorderOf = (): SessionRecorder =>
  new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'sess-judge');

/** 新完成判定状态。 */
const claimOf = (): CompletionClaim => ({
  gated: false,
  reviewed: false,
  verificationState: 'not-run',
});

/** 取事件流里的文本内容（system/user 都是 {content}）。 */
const contentsOf = (recorder: SessionRecorder): readonly string[] =>
  recorder.eventsSinceTurnStart().map((event) => {
    const payload = event.payload as { content?: unknown };
    return typeof payload.content === 'string' ? payload.content : '';
  });

test('无闸门/无审查/无待办：证据与引用都通过 ⇒ done', async () => {
  const recorder = recorderOf();
  const judge = new TurnCompletionJudge({ recorder });
  const claim = claimOf();
  assert.equal(await judge.judge(claim, 'sess-1', 1, false), 'done');
  assert.equal(claim.verificationState, 'not-run');
});

test('证据下限：有工具调用但全部失败 ⇒ unverified，但仍允许收尾', async () => {
  const recorder = recorderOf();
  recorder.toolCall('c1', 'read_file', { path: 'src/a.ts' });
  recorder.toolResult('c1', false, undefined, 'not found');
  const judge = new TurnCompletionJudge({ recorder });
  const claim = claimOf();
  assert.equal(await judge.judge(claim, 'sess-1', 2, false), 'done');
  assert.equal(claim.verificationState, 'unverified');
});

test('结论引用：写类工具成功但收尾零引用 ⇒ unverified；有 file:line 则不改状态', async () => {
  const missing = recorderOf();
  missing.toolCall('c1', 'write_file', { path: 'src/a.ts' });
  missing.toolResult('c1', true, 'Wrote src/a.ts');
  missing.assistant('已完成');
  const missingClaim = claimOf();
  assert.equal(
    await new TurnCompletionJudge({ recorder: missing }).judge(missingClaim, 'sess-1', 3, false),
    'done',
  );
  assert.equal(missingClaim.verificationState, 'unverified');

  const cited = recorderOf();
  cited.toolCall('c1', 'write_file', { path: 'src/a.ts' });
  cited.toolResult('c1', true, 'Wrote src/a.ts');
  cited.assistant('已写入 src/a.ts:1，测试通过。');
  const citedClaim = claimOf();
  assert.equal(
    await new TurnCompletionJudge({ recorder: cited }).judge(citedClaim, 'sess-1', 3, false),
    'done',
  );
  assert.equal(citedClaim.verificationState, 'not-run');
});

test('turn-end 闸门：本回合无变更不问；isValid()=false（曾失效）则仍问一次', async () => {
  const unchanged = new StubGate('turn-end', 'should not run');
  const tracker = new StubTurnDiff();
  tracker.changed = 0;
  const claimA = claimOf();
  assert.equal(
    await new TurnCompletionJudge({ recorder: recorderOf(), completionGate: unchanged, turnDiff: tracker })
      .judge(claimA, 'sess-1', 1, false),
    'done',
  );
  assert.equal(unchanged.calls, 0);

  const invalidated = new StubGate('turn-end', 'needs verify');
  const invalidTracker = new StubTurnDiff();
  invalidTracker.changed = 0;
  invalidTracker.valid = false;
  const claimB = claimOf();
  assert.equal(
    await new TurnCompletionJudge({
      recorder: recorderOf(),
      completionGate: invalidated,
      turnDiff: invalidTracker,
    }).judge(claimB, 'sess-1', 1, false),
    'retry',
  );
  assert.equal(invalidated.calls, 1);
  assert.equal(claimB.verificationState, 'failed');
});

test('失败摘要：回灌 user 事件并 retry；同签名第二次 ⇒ VRR-Stop 收尾', async () => {
  const ledger = new TurnFailureLedger();
  const gate = new StubGate('status', 'sha256:deadbeef');
  const recorder = recorderOf();
  const judge = new TurnCompletionJudge({ recorder, completionGate: gate, failureLedger: ledger });

  const first = claimOf();
  assert.equal(await judge.judge(first, 'sess-vrr', 2, false), 'retry');
  assert.equal(first.gated, true);
  assert.equal(first.verificationState, 'failed');
  assert.ok(contentsOf(recorder).some((content) => content.includes('sha256:deadbeef')));

  // 第二次宣告：同签名（归一化后相同）⇒ 停止注入，如实记 failed 并收尾。
  const second = claimOf();
  assert.equal(await judge.judge(second, 'sess-vrr', 3, false), 'done');
  assert.equal(second.gated, true);
  assert.equal(second.verificationState, 'failed');
  assert.ok(contentsOf(recorder).some((content) => content.includes('VRR-Stop')));
});

test('闸门放行（undefined）后清除上次签名：再次同签名仍会回灌一次', async () => {
  const ledger = new TurnFailureLedger();
  ledger.record('sess-clear', ledger.signatureOf('same digest'));
  const gate = new StubGate('status', undefined);
  const judge = new TurnCompletionJudge({ recorder: recorderOf(), completionGate: gate, failureLedger: ledger });
  const claim = claimOf();
  assert.equal(await judge.judge(claim, 'sess-clear', 1, false), 'done');
  // clear 后再来同样签名 ⇒ sameAsLast 为 false ⇒ 重新回灌。
  const blocked = new StubGate('status', 'same digest');
  const blockedJudge = new TurnCompletionJudge({
    recorder: recorderOf(),
    completionGate: blocked,
    failureLedger: ledger,
  });
  const blockedClaim = claimOf();
  assert.equal(await blockedJudge.judge(blockedClaim, 'sess-clear', 2, false), 'retry');
});

test('R4/p13-3：同回合二次宣告不清失败签名 ⇒ 跨回合同签名仍触发 VRR-Stop', async () => {
  const ledger = new TurnFailureLedger();
  const gate = new StubGate('status', 'sha256:cafebabe');
  const judge = new TurnCompletionJudge({ recorder: recorderOf(), completionGate: gate, failureLedger: ledger });

  // 回合一：首次宣告 ⇒ 回灌失败签名并 retry；同回合二次宣告（claim.gated）只放行、不再核验。
  const first = claimOf();
  assert.equal(await judge.judge(first, 'sess-vrr-cross', 1, false), 'retry');
  assert.equal(first.gated, true);
  assert.equal(await judge.judge(first, 'sess-vrr-cross', 2, false), 'done');
  assert.equal(first.verificationState, 'unverified');

  // 回合二（新 claim，同一会话、同签名）：签名必须仍在 ⇒ VRR-Stop 收尾（旧实现被二次宣告清掉，误判 retry）。
  const second = claimOf();
  const gateAgain = new StubGate('status', 'sha256:cafebabe');
  const judgeAgain = new TurnCompletionJudge({
    recorder: recorderOf(),
    completionGate: gateAgain,
    failureLedger: ledger,
  });
  assert.equal(await judgeAgain.judge(second, 'sess-vrr-cross', 1, false), 'done');
  assert.equal(second.gated, true);
  assert.equal(second.verificationState, 'failed', '跨回合同签名必须止损并如实记 failed');
});

test('独立审查 reviewBlock：blocker/major 阻断并 retry，minor 不阻断', async () => {
  const reviewer = new StubReviewer();
  reviewer.report = {
    ok: true,
    raw: 'raw',
    findings: [
      { severity: 'blocker', file: 'src/a.ts', line: 3, issue: '溢出', evidence: 'poc' },
      { severity: 'major', file: 'src/b.ts', issue: '缺测', evidence: 'coverage' },
      { severity: 'minor', file: 'src/c.ts', issue: '命名', evidence: 'style' },
    ],
  };
  const tracker = new StubTurnDiff();
  tracker.changed = 1;
  const recorder = recorderOf();
  const claim = claimOf();
  const judge = new TurnCompletionJudge({
    recorder,
    reviewer,
    reviewBlock: true,
    turnDiff: tracker,
  });
  assert.equal(await judge.judge(claim, 'sess-review', 4, false), 'retry');
  assert.equal(claim.reviewed, true);
  assert.equal(claim.verificationState, 'failed');
  assert.ok(contentsOf(recorder).some((content) => content.includes('src/a.ts:3')));

  // advisory：不阻断、不改验证状态，但留 system 痕。
  const advisoryReviewer = new StubReviewer();
  advisoryReviewer.report = reviewer.report;
  const advisoryRecorder = recorderOf();
  const advisoryClaim = claimOf();
  const advisory = new TurnCompletionJudge({
    recorder: advisoryRecorder,
    reviewer: advisoryReviewer,
    turnDiff: tracker,
  });
  assert.equal(await advisory.judge(advisoryClaim, 'sess-review', 4, false), 'done');
  assert.equal(advisoryClaim.verificationState, 'not-run');
  assert.ok(contentsOf(advisoryRecorder).some((content) => content.includes('src/a.ts')));
});

test('独立审查：无 diff / 无阻断 / 不可解析 / 异常 / 取消 的分支', async () => {
  // 无 diff ⇒ 不调用 reviewer。
  const trackerNoDiff = new StubTurnDiff();
  trackerNoDiff.changed = 1;
  trackerNoDiff.diff = '   ';
  const reviewerNoDiff = new StubReviewer();
  await new TurnCompletionJudge({
    recorder: recorderOf(),
    reviewer: reviewerNoDiff,
    turnDiff: trackerNoDiff,
  }).judge(claimOf(), 'sess-1', 1, false);
  assert.equal(reviewerNoDiff.calls, 0);

  // 只有 minor ⇒ 不阻断。
  const minor = new StubReviewer();
  minor.report = {
    ok: true,
    raw: '',
    findings: [{ severity: 'minor', file: 'a.ts', issue: 'x', evidence: 'y' }],
  };
  const tracker = new StubTurnDiff();
  tracker.changed = 1;
  assert.equal(
    await new TurnCompletionJudge({ recorder: recorderOf(), reviewer: minor, turnDiff: tracker })
      .judge(claimOf(), 'sess-1', 1, false),
    'done',
  );

  // 不可解析：block 时按 unparsable 阻断；advisory 时放行。
  const unparsable = new StubReviewer();
  unparsable.report = { ok: false, findings: [], raw: 'garbage' };
  const blockedClaim = claimOf();
  assert.equal(
    await new TurnCompletionJudge({
      recorder: recorderOf(),
      reviewer: unparsable,
      reviewBlock: true,
      turnDiff: tracker,
    }).judge(blockedClaim, 'sess-1', 1, false),
    'retry',
  );
  assert.equal(
    await new TurnCompletionJudge({ recorder: recorderOf(), reviewer: unparsable, turnDiff: tracker })
      .judge(claimOf(), 'sess-1', 1, false),
    'done',
  );

  // 一般异常：block 时把错误文本当摘要阻断；advisory 时降级放行。
  const throwing = new StubReviewer();
  throwing.error = new Error('reviewer crashed');
  const throwBlocked = claimOf();
  assert.equal(
    await new TurnCompletionJudge({
      recorder: recorderOf(),
      reviewer: throwing,
      reviewBlock: true,
      turnDiff: tracker,
    }).judge(throwBlocked, 'sess-1', 1, false),
    'retry',
  );
  assert.equal(
    await new TurnCompletionJudge({ recorder: recorderOf(), reviewer: throwing, turnDiff: tracker })
      .judge(claimOf(), 'sess-1', 1, false),
    'done',
  );

  // 预算异常：记 warn 后按普通失败处理（advisory 放行）。
  const budget = new StubReviewer();
  budget.error = new TokenBudgetExceededError(100, 101);
  assert.equal(
    await new TurnCompletionJudge({ recorder: recorderOf(), reviewer: budget, turnDiff: tracker })
      .judge(claimOf(), 'sess-1', 1, false),
    'done',
  );
});

test('审查期取消穿透：CancelledError 不被降级吞掉', async () => {
  const reviewer = new StubReviewer();
  reviewer.error = new CancelledError('user');
  const tracker = new StubTurnDiff();
  tracker.changed = 1;
  await assert.rejects(
    () =>
      new TurnCompletionJudge({ recorder: recorderOf(), reviewer, turnDiff: tracker }).judge(
        claimOf(),
        'sess-1',
        1,
        false,
      ),
    (error: unknown) => CancelledError.is(error),
  );

  // 信号已取消：review 抛错后 catch 首行 throwIfCancelled 再次上抛。
  const okReviewer = new StubReviewer();
  const aborted = new AbortController();
  aborted.abort();
  const aborting = new TurnCompletionJudge({
    recorder: recorderOf(),
    reviewer: okReviewer,
    turnDiff: tracker,
  });
  await assert.rejects(
    () => aborting.judge(claimOf(), 'sess-1', 1, false, aborted.signal),
    (error: unknown) => CancelledError.is(error),
  );
});

test('gate 已用（二次宣告）：直接 unverified 收尾，不再跑 reviewer，也不再被待办纠偏拉回', async () => {
  const reviewer = new StubReviewer();
  const recorder = recorderOf();
  const claim: CompletionClaim = { gated: true, reviewed: false, verificationState: 'not-run' };
  const todo = new StubTodo();
  todo.items = [{ content: '未完成项', status: 'pending' }];
  const judge = new TurnCompletionJudge({ recorder, reviewer, todo });
  // CR 修复：`close` + 已 gated 表示「不再修复、直接收尾」；旧实现吞掉 close 继续 nudge。
  assert.equal(await judge.judge(claim, 'sess-1', 5, false), 'done');
  assert.equal(claim.verificationState, 'unverified');
  assert.equal(reviewer.calls, 0);
  assert.ok(contentsOf(recorder).some((content) => content.includes('未验证')));
  // 无未完成待办时同路径返回 done。
  todo.items = [];
  const doneClaim: CompletionClaim = { gated: true, reviewed: false, verificationState: 'not-run' };
  assert.equal(await judge.judge(doneClaim, 'sess-1', 5, false), 'done');
});

test('未完成待办：普通项注入 todoNudge；决策点项注入 todoNudgeGates；已纠偏过则放行', async () => {
  const todo = new StubTodo();
  todo.items = [
    { content: '继续跑测试', status: 'pending' },
    { content: '已完成项', status: 'completed' },
    { content: '需要用户确认部署目标', status: 'in_progress' },
  ];
  const recorder = recorderOf();
  const judge = new TurnCompletionJudge({ recorder, todo });
  assert.equal(await judge.judge(claimOf(), 'sess-1', 1, false), 'nudge');
  const injected = contentsOf(recorder).join('\n');
  assert.ok(injected.includes('继续跑测试'));
  assert.ok(injected.includes('需要用户确认部署目标'));

  // todoReminded=true ⇒ 不再纠偏。
  assert.equal(await judge.judge(claimOf(), 'sess-1', 2, true), 'done');

  // 只有普通项 ⇒ 另一条文案分支。
  const plainTodo = new StubTodo();
  plainTodo.items = [{ content: '补文档', status: 'in_progress' }];
  const plainRecorder = recorderOf();
  const plainJudge = new TurnCompletionJudge({ recorder: plainRecorder, todo: plainTodo });
  assert.equal(await plainJudge.judge(claimOf(), 'sess-1', 1, false), 'nudge');

  // 无未完成项 ⇒ done。
  const emptyTodo = new StubTodo();
  assert.equal(
    await new TurnCompletionJudge({ recorder: recorderOf(), todo: emptyTodo }).judge(
      claimOf(),
      'sess-1',
      1,
      false,
    ),
    'done',
  );
});

test('retry 优先于待办纠偏（handleClaim 返回 retry 直接短路）', async () => {
  const gate = new StubGate('status', 'still failing');
  const todo = new StubTodo();
  todo.items = [{ content: '未完成项', status: 'pending' }];
  assert.equal(
    await new TurnCompletionJudge({
      recorder: recorderOf(),
      completionGate: gate,
      todo,
      failureLedger: new TurnFailureLedger(),
    }).judge(claimOf(), 'sess-1', 1, false),
    'retry',
  );
});
