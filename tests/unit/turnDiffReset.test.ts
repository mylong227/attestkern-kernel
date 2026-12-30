/**
 * 失败回合不得把变更基线泄漏给下一回合（2026-11-08 审计 P1 回归）。
 *
 * `TurnDiffTracker` 经 `runtime.turnDiff` **跨回合共享**，而旧实现只在 `closeTurn` 里
 * `reset()`——回合抛异常时那条路径根本不会执行。于是失败回合留下的 baseline/current 被带进
 * 下一回合：下一回合哪怕一个文件都没写，回合末也会产出一份属于上一回合的 `turn_diff`，
 * 完成判定器还会据此误判「本回合改过文件」而平白跑一次 turn-end 验证。
 *
 * 修复：`TurnRunner.run` 在**回合起点**重置（`closeTurn` 的收尾重置保留）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';
import { TurnPolicy } from '../../src/kernel/core/turn/turnPolicy.ts';
import { TurnDiffTracker } from '../../src/kernel/core/turnDiffTracker.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import type { StepRunner } from '../../src/kernel/composition/stepRunner.ts';
import { TurnDiffHooks } from '../../src/kernel/adapters/diff/turnDiffHooks.ts';
import { WorkspaceRevision } from '../../src/kernel/adapters/workspace/workspaceRevision.ts';
import { TurnCompletionJudge, type CompletionClaim } from '../../src/kernel/core/loop/turnCompletionJudge.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';

/** 本文件的会话 id（变更追踪按会话分区，读写必须同键）。 */
const SESSION = 'sess-turn-diff-reset';

/**
 * 脚本化单步执行器：第 1 回合「写文件后抛错」，之后每回合只产出文本。
 *
 * 只实现 `TurnRunner` 实际消费的成员（本用例不注入 loopGuard，故不读 toolCalls 观测）。
 */
class ScriptedStepRunner {
  public readonly toolCallsOfLastStep: readonly never[] = [];
  public readonly toolResultsOfLastStep: readonly never[] = [];
  public readonly usageOfLastStep: undefined = undefined;
  public calls = 0;

  /**
   * @param turnDiff 共享的回合变更追踪器（模拟真实工具钩子登记写入）。
   */
  public constructor(private readonly turnDiff: TurnDiffTracker) {}

  /**
   * @returns 文本步（第 1 回合先登记写入再抛错）。
   * @throws Error 第 1 回合模拟模型/工具链路崩溃。
   */
  public async run(): Promise<'text'> {
    this.calls += 1;
    if (this.calls === 1) {
      this.turnDiff.recordBaseline(SESSION, '/ws/first-turn.ts', null);
      this.turnDiff.noteWrite(SESSION, '/ws/first-turn.ts', 'export const firstTurn = 1;\n');
      throw new Error('回合 1 崩了');
    }
    return 'text';
  }

  /**
   * @returns 兜底总结文本。
   */
  public async finalize(): Promise<string> {
    return '第二回合完成';
  }
}

test('失败回合的写入基线不得泄漏：下一回合无写入时不得产出 turn_diff', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), SESSION);
  const turnDiff = new TurnDiffTracker();
  const step = new ScriptedStepRunner(turnDiff) as unknown as StepRunner;
  const runner = new TurnRunner({
    stepRunner: step,
    recorder,
    policy: TurnPolicy.of({ maxSteps: 2 }),
    services: { turnDiff },
  });

  await assert.rejects(
    runner.run({ sessionId: SESSION, workspaceRoot: '/ws' }),
    /回合 1 崩了/u,
    '第 1 回合异常必须按原语义上抛',
  );
  // 异常出口没有 closeTurn：旧实现会留下 '/ws/first-turn.ts' 的 current 快照。
  const leaked = turnDiff.changedPaths(SESSION);
  assert.deepEqual(leaked, ['/ws/first-turn.ts'], '前提：失败回合确实留下了基线（否则测不到泄漏）');

  const second = await runner.run({ sessionId: SESSION, workspaceRoot: '/ws' });
  assert.equal(second.steps, 1, '第 2 回合应正常收尾');

  const diffs = log.byType('turn_diff');
  assert.equal(
    diffs.length,
    0,
    '第 2 回合一个文件都没写，不得产出含有第 1 回合文件的 turn_diff（基线泄漏）',
  );
  assert.equal(turnDiff.changedCount(SESSION), 0, '收尾后追踪器必须回到空状态');
});

test('无法安全定位目标时，删除和编辑钩子都撤销本回合差异，无须执行命令', async () => {
  const tracker = new TurnDiffTracker();
  const hooks = new TurnDiffHooks(tracker, process.cwd()).hooks();
  const unsafe = 'bad\0path';
  const shell = { sessionId: SESSION, toolName: TOOL_NAMES.shell, target: unsafe, args: { command: `rm ${unsafe}` } };
  const ok = { callId: 'test', ok: true };
  await hooks.pre?.(shell);
  assert.equal(tracker.isValid(SESSION), false);
  tracker.reset(SESSION);
  await hooks.post?.(shell, ok);
  assert.equal(tracker.isValid(SESSION), false);
  tracker.reset(SESSION);
  await hooks.post?.({ ...shell, toolName: TOOL_NAMES.edit, args: { path: '../outside' } }, ok);
  assert.equal(tracker.isValid(SESSION), false);
});

test('并发会话：hooks 按 sessionId 记账，另一会话的 reset 清不掉本会话的 diff', async ({ onTestFinished }) => {
  const tracker = new TurnDiffTracker();
  const root = await mkdtemp(join(tmpdir(), 'diff-sessions-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const hooks = new TurnDiffHooks(tracker, root).hooks();
  /** 造一个 write_file 钩子上下文（pre/post 同参）。 */
  const contextOf = (sessionId: string, fileName: string) => ({
    sessionId,
    toolName: TOOL_NAMES.writeFile,
    target: join(root, fileName),
    args: { path: fileName, content: `content of ${fileName}` },
  });
  // 会话 A、B 各写一个文件（走真实钩子：pre 抓基线 → post 记写后内容）。
  await hooks.pre?.(contextOf('sess-a', 'a.ts'));
  await writeFile(join(root, 'a.ts'), 'content of a.ts');
  await hooks.post?.(contextOf('sess-a', 'a.ts'), { callId: 'call-a', ok: true });
  await hooks.pre?.(contextOf('sess-b', 'b.ts'));
  await writeFile(join(root, 'b.ts'), 'content of b.ts');
  await hooks.post?.(contextOf('sess-b', 'b.ts'), { callId: 'call-b', ok: true });

  // 会话 B 进入新回合：reset 只清 B 的分区。
  tracker.reset('sess-b');

  assert.equal(tracker.changedCount('sess-a'), 1, 'A 的写入不得被 B 的 reset 清掉');
  const diffA = tracker.getUnifiedDiff('sess-a') ?? '';
  assert.match(diffA, /a\.ts/u, 'A 的 diff 必须包含自己的写入');
  assert.doesNotMatch(diffA, /b\.ts/u, 'A 的 diff 不得混入 B 的文件（跨会话泄漏）');
  assert.equal(tracker.getUnifiedDiff('sess-b'), undefined, 'B 的 reset 必须清掉自己的回合状态');
});

test('新建空文件与修改混用仍包含两个目标，删除空文件与删除不存在的文件有别', () => {
  const tracker = new TurnDiffTracker();
  tracker.recordBaseline(SESSION, 'new.ts', null);
  tracker.noteWrite(SESSION, 'new.ts', '');
  tracker.noteWrite(SESSION, 'other.ts', 'other');
  assert.equal(tracker.changedCount(SESSION), 2);
  assert.match(tracker.getUnifiedDiff(SESSION) ?? '', /--- \/dev\/null\n\+\+\+ b\/new\.ts/u);
  assert.match(tracker.getUnifiedDiff(SESSION) ?? '', /other\.ts/u);
  assert.equal(tracker.postimageDigests(SESSION)?.size, 2);
  tracker.noteWrite(SESSION, 'new.ts', null);
  tracker.noteWrite(SESSION, 'absent.ts', null);
  assert.deepEqual(tracker.changedPaths(SESSION), ['other.ts']);
  tracker.recordBaseline(SESSION, 'empty.ts', '');
  tracker.noteWrite(SESSION, 'empty.ts', null);
  assert.match(tracker.getUnifiedDiff(SESSION) ?? '', /--- a\/empty\.ts\n\+\+\+ \/dev\/null/u);
  assert.equal(tracker.postimageDigests(SESSION), undefined);
});

test('强制审查同时收到新建空文件和普通修改，追加未知脚本时不能复用完整审查', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'diff-review-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const turnDiff = new TurnDiffTracker();
  const hooks = new TurnDiffHooks(turnDiff, root).hooks();
  const observer = new WorkspaceRevision();
  const reviews: string[] = [];
  const judge = new TurnCompletionJudge({
    recorder: new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION),
    turnDiff, reviewBlock: true, reviewer: {
      observeRevision: (signal, postimages) => observer.observe(root, signal, postimages),
      review: async ({ diff }) => {
        reviews.push(diff);
        return { ok: true, raw: '', findings: [] };
      },
    },
  });
  await writeFile(join(root, 'other.ts'), 'before');
  for (const args of [{ path: 'new.ts', content: '' }, { path: 'other.ts', content: 'after' }]) {
    const context = { sessionId: SESSION, toolName: TOOL_NAMES.writeFile, target: args.path, args };
    await hooks.pre?.(context);
    await writeFile(join(root, args.path), args.content);
    await hooks.post?.(context, { callId: args.path, ok: true });
  }
  const claim: CompletionClaim = { gated: false, reviewed: false, verificationState: 'not-run' };
  await judge.judge(claim, SESSION, 1, false);
  assert.equal(reviews.length, 1);
  assert.match(reviews[0] ?? '', /--- \/dev\/null\n\+\+\+ b\/new\.ts/u);
  assert.match(reviews[0] ?? '', /other\.ts[\s\S]*-before\n\+after/u);
  assert.equal(claim.review?.coverage, 'complete');
  await hooks.pre?.({ sessionId: SESSION, toolName: TOOL_NAMES.shell, target: '', args: { command: 'npm test' } });
  judge.review.freeze(claim, SESSION);
  assert.equal(claim.review?.coverage, 'unknown');
  assert.equal(claim.verificationState, 'unverified');
});

test('实际补丁清单必须覆盖全部变化，缺报、重复和越界均失效，未变候选可不报', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'diff-patch-targets-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const patch = ['a', 'b'].map(name => `--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-old\n+new\n`).join('');
  const context = { sessionId: SESSION, toolName: TOOL_NAMES.applyPatch, target: '', args: { patch } };
  for (const paths of [undefined, [], ['a'], ['a', 'b'], ['a', 'b', 'b'], ['a', 'x']]) {
    const tracker = new TurnDiffTracker();
    const hooks = new TurnDiffHooks(tracker, root).hooks();
    await writeFile(join(root, 'a'), 'old');
    await writeFile(join(root, 'b'), 'old');
    await hooks.pre?.(context);
    await writeFile(join(root, 'a'), 'new');
    await writeFile(join(root, 'b'), 'new');
    await hooks.post?.(context, { callId: 'patch', ok: true, ...(paths ? { writtenPaths: paths } : {}) });
    assert.equal(tracker.isValid(SESSION), paths?.join() === 'a,b');
    if (tracker.isValid(SESSION)) assert.deepEqual(tracker.changedPaths(SESSION), ['a', 'b']);
  }
  const tracker = new TurnDiffTracker();
  const hooks = new TurnDiffHooks(tracker, root).hooks();
  await hooks.pre?.(context);
  await hooks.post?.(context, { callId: 'no-change', ok: true, writtenPaths: [] });
  assert.equal(tracker.changedCount(SESSION), 0);
  assert.equal(tracker.isValid(SESSION), true);
  await hooks.pre?.(context);
  await writeFile(join(root, 'a'), 'changed');
  await hooks.post?.(context, { callId: 'partial-change', ok: true, writtenPaths: ['a'] });
  assert.deepEqual(tracker.changedPaths(SESSION), ['a']);
  await hooks.pre?.(context);
  await hooks.post?.(context, { callId: 'false-report', ok: true, writtenPaths: ['a'] });
  assert.equal(tracker.isValid(SESSION), false);
});
