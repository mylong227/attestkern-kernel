/**
 * 核心域覆盖率补测（wave3）：会话开场注入器全分支 + 回合执行器边界路径。
 *
 * 全部本地：技能/记忆/步执行器均为确定性假件，不触网、不跑真实模型。
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';

import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { MemoryFact } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { LongTermMemoryPort } from '../../../../src/contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { SkillRegistryPort } from '../../../../src/contracts/ports/skill/skillRegistryPort.ts';
import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';
import type { StepRunner } from '../../../../src/kernel/composition/stepRunner.ts';
import type { StepOutcome } from '../../../../src/kernel/core/stepTypes/stepOutcome.ts';
import { BudgetExceededError } from '../../../../src/contracts/errors/budgetExceededError.ts';
import { ModelCallError } from '../../../../src/contracts/errors/modelCallError.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { SessionInjector } from '../../../../src/kernel/context/sessionInjector.ts';
import { runtimePolicyResolver } from '../../../../src/kernel/config/runtimePolicyResolver.ts';
import { TurnRunner } from '../../../../src/kernel/core/turnRunner.ts';
import { TurnPolicy } from '../../../../src/kernel/core/turn/turnPolicy.ts';
import { TurnCostEnvelope } from '../../../../src/kernel/core/loop/turnCostEnvelope.ts';
import { CancelledError } from '../../../../src/foundation/cancelledError.ts';
import { TokenBudgetExceededError } from '../../../../src/kernel/core/turn/tokenBudgetExceededError.ts';

const originalEnv = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(originalEnv)) process.env[key] = value;
});

const recorderOf = (log: AppendOnlyEventLog): SessionRecorder =>
  new SessionRecorder(log, { name: 'silent', emit: () => {} }, 'session-1');

const skillOf = (name: string, overrides: Partial<Skill> = {}): Skill => ({
  name,
  description: `desc-${name}`,
  instructions: `do-${name}`,
  ...overrides,
});

const skillRegistryOf = (skills: readonly Skill[]): SkillRegistryPort =>
  ({
    register: () => {},
    replace: () => {},
    remove: () => false,
    list: () => skills,
    match: () => skills,
    selectForPrompt: () => skills,
    rankForPrompt: (prompt: string) =>
      skills
        .filter((skill) => prompt.includes(skill.name))
        .map((skill) => ({ skill, score: 5 })),
    get: (name: string) => skills.find((skill) => skill.name === name),
    render: (skill: Skill) => `[skill:${skill.name}] ${skill.instructions}`,
    composeByTwist: (a: Skill) => a,
  }) as SkillRegistryPort;

const factOf = (id: string, overrides: Partial<MemoryFact> = {}): MemoryFact => ({
  id,
  text: `fact-${id}`,
  importance: 3,
  createdAt: '2026-01-01T00:00:00Z',
  sessionId: 'other-session',
  source: 'tool',
  ...overrides,
});

const memoryOf = (facts: readonly MemoryFact[]): LongTermMemoryPort =>
  ({
    name: 'fake-memory',
    remember: () => {},
    recall: (_query: string, k: number) => facts.slice(0, k),
    all: () => facts,
    count: facts.length,
    get: (id: string) => facts.find((fact) => fact.id === id),
    update: () => true,
    delete: () => true,
  }) as LongTermMemoryPort;

// ---------------------------------------------------------------------------
// SessionInjector
// ---------------------------------------------------------------------------

test('session-injector-no-deps：无技能/无 primer 时零事件', () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  new SessionInjector({}).open(recorder, log, 'prompt', 'session-1');
  assert.equal(log.byType('system').length, 0);
});

test('session-injector-skills：命中技能渲染注入；已注入文本不重复；预算裁剪记录 dropped', () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const skills = [skillOf('alpha'), skillOf('beta')];
  const injector = new SessionInjector({ skills: skillRegistryOf(skills), skillBudgetChars: 200 });
  injector.open(recorder, log, 'alpha beta', 'session-1');
  assert.equal(log.byType('system').length, 2);
  const before = log.byType('system').length;
  injector.open(recorder, log, 'alpha beta', 'session-1');
  assert.equal(log.byType('system').length, before, '同技能文本不得重复注入');

  const smallLog = new AppendOnlyEventLog();
  const small = new SessionInjector({ skills: skillRegistryOf(skills), skillBudgetChars: 1 });
  small.open(recorderOf(smallLog), smallLog, 'alpha beta', 'session-1');
  assert.ok(smallLog.byType('system').length < 2, '预算不足时裁剪弱项');
});

test('session-injector-skills-conflict：独占资源冲突走 dropped/conflicts 日志分支', () => {
  const log = new AppendOnlyEventLog();
  const skills = [
    skillOf('alpha', { exclusive: true, resources: ['browser'], tags: ['web'] }),
    skillOf('beta', { exclusive: true, resources: ['browser'], tags: ['web'] }),
  ];
  new SessionInjector({ skills: skillRegistryOf(skills) }).open(recorderOf(log), log, 'alpha beta', 'session-1');
  assert.equal(log.byType('system').length, 1);
});

test('session-injector-primer-disabled：未开 ATTESTKERN_MEMORY_PRIMER 时不注入记忆', () => {
  delete process.env.ATTESTKERN_MEMORY_PRIMER;
  const log = new AppendOnlyEventLog();
  new SessionInjector({ longTermMemory: memoryOf([factOf('a')]), flags: runtimePolicyResolver.resolve(process.env) }).open(recorderOf(log), log, 'q', 'session-1');
  assert.equal(log.byType('system').length, 0);
});

test('session-injector-primer：开启后过滤本会话/不可信/过期事实并按重要度回退', () => {
  process.env.ATTESTKERN_MEMORY_PRIMER = '1';
  const facts = [
    factOf('self', { sessionId: 'session-1', importance: 5 }),
    factOf('untrusted', { trust: 'untrusted', importance: 5 }),
    factOf('expired', { expiresAt: '2020-01-01T00:00:00Z', importance: 5 }),
    factOf('bad-date', { expiresAt: 'not-a-date', importance: 4 }),
    factOf('good', { importance: 2 }),
  ];
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  new SessionInjector({ longTermMemory: memoryOf(facts), trustedOnly: true, flags: runtimePolicyResolver.resolve(process.env) }).open(recorder, log, 'q', 'session-1');
  const injected = log.byType('system');
  assert.equal(injected.length, 1);
  const content = (injected[0]?.payload as { content: string }).content;
  assert.match(content, /fact-good/u);
  assert.doesNotMatch(content, /fact-self|fact-untrusted|fact-expired/u);
});

test('端口未隔离时，召回与回退均不能注入跨域或尚未生效的记忆', () => {
  process.env.ATTESTKERN_MEMORY_PRIMER = '1';
  const past = '2020-01-01T00:00:00Z';
  const future = '2999-01-01T00:00:00Z';
  const local = factOf('local', { scopeId: 'a', validAt: past, recordedAt: past });
  const others = [
    factOf('foreign', { scopeId: 'b' }), factOf('unscoped'),
    factOf('future', { scopeId: 'a', validAt: future }), factOf('unknown', { scopeId: 'a', recordedAt: future }),
  ];
  const all = [...others, local];
  for (const matches of [others, all]) {
    const log = new AppendOnlyEventLog();
    const memory = { ...memoryOf(all), recall: () => matches };
    new SessionInjector({ longTermMemory: memory, memoryScopeId: ' a ', flags: runtimePolicyResolver.resolve(process.env) }).open(recorderOf(log), log, 'q', 'session-1');
    const content = (log.byType('system')[0]?.payload as { content: string }).content;
    assert.match(content, /fact-local/u);
    assert.doesNotMatch(content, /fact-foreign|fact-unscoped|fact-future|fact-unknown/u);
  }
});

test('无相关召回时按重要度补入有效记忆，已删除和本轮记忆不能补入', () => {
  process.env.ATTESTKERN_MEMORY_PRIMER = '1';
  const self = factOf('self', { sessionId: 'session-1' });
  const log = new AppendOnlyEventLog();
  const all = [
    self, factOf('removed', { tombstonedAt: '2020-01-01T00:00:00Z' }),
    factOf('low', { importance: 1 }), factOf('high', { importance: 5 }),
  ];
  const memory = { ...memoryOf(all), recall: () => [self] };
  new SessionInjector({ longTermMemory: memory, flags: runtimePolicyResolver.resolve(process.env) }).open(recorderOf(log), log, 'q', 'session-1');
  const content = (log.byType('system')[0]?.payload as { content: string }).content;
  assert.match(content, /fact-high[\s\S]*fact-low/u);
  assert.doesNotMatch(content, /fact-removed|fact-self/u);
  const empty = new AppendOnlyEventLog();
  new SessionInjector({ longTermMemory: memoryOf([self]), flags: runtimePolicyResolver.resolve(process.env) }).open(recorderOf(empty), empty, 'q', 'session-1');
  assert.equal(empty.byType('system').length, 0);
});

test('session-injector-primer-dup/topic：已有 primer 标记则跳过；topic/untrusted 渲染进行', () => {
  process.env.ATTESTKERN_MEMORY_PRIMER = '1';
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const marker = new SessionInjector({ longTermMemory: memoryOf([factOf('a')]), flags: runtimePolicyResolver.resolve(process.env) });
  marker.open(recorder, log, 'q', 'session-1');
  const injected = log.byType('system');
  assert.equal(injected.length, 1);

  const second = new SessionInjector({ longTermMemory: memoryOf([factOf('b', { topic: 'pref', trust: 'untrusted' })]), flags: runtimePolicyResolver.resolve(process.env) });
  second.open(recorder, log, 'q', 'session-1');
  assert.equal(log.byType('system').length, 1, 'primer 每会话只注入一次');

  const lines = SessionInjector.renderMemoryFacts([
    factOf('c', { topic: 'topic-x', trust: 'untrusted' }),
    factOf('d'),
  ]);
  assert.match(lines, /topic-x/u);
  assert.match(lines, /fact-d/u);
});

test('session-injector-primer-empty/recall：无可注入事实时不写事件；recall 为空走 all 回退', () => {
  process.env.ATTESTKERN_MEMORY_PRIMER = '1';
  const emptyLog = new AppendOnlyEventLog();
  new SessionInjector({ longTermMemory: memoryOf([]), flags: runtimePolicyResolver.resolve(process.env) }).open(recorderOf(emptyLog), emptyLog, 'q', 'session-1');
  assert.equal(emptyLog.byType('system').length, 0);

  const recallMiss = new (class {
    public readonly name = 'recall-miss';
    public readonly count = 1;
    public remember(): void {}
    public recall(): readonly MemoryFact[] {
      return [];
    }
    public all(): readonly MemoryFact[] {
      return [factOf('fallback', { importance: 5 })];
    }
    public get(): MemoryFact | undefined {
      return undefined;
    }
    public update(): boolean {
      return true;
    }
    public delete(): boolean {
      return false;
    }
  })();
  const fallbackLog = new AppendOnlyEventLog();
  new SessionInjector({ longTermMemory: recallMiss, flags: runtimePolicyResolver.resolve(process.env) }).open(recorderOf(fallbackLog), fallbackLog, 'q', 'session-1');
  assert.equal(fallbackLog.byType('system').length, 1);
});

test('session-injector-log-shapes：system 事件缺 content/null payload 不误判已注入', () => {
  const log = new AppendOnlyEventLog();
  log.append({ id: '1', type: 'system', sessionId: 's', timestamp: '', payload: null });
  log.append({ id: '2', type: 'system', sessionId: 's', timestamp: '', payload: { content: 42 } });
  log.append({ id: '3', type: 'system', sessionId: 's', timestamp: '', payload: { content: '' } });
  const recorder = recorderOf(log);
  new SessionInjector({ skills: skillRegistryOf([skillOf('alpha')]) }).open(recorder, log, 'alpha', 'session-1');
  assert.equal(log.byType('system').length, 4);
});

// ---------------------------------------------------------------------------
// TurnRunner
// ---------------------------------------------------------------------------

type StepBehavior = {
  readonly outcomes?: readonly StepOutcome[];
  readonly throwError?: (index: number) => Error | undefined;
  readonly onRun?: () => void;
  readonly finalizeText?: string;
  readonly tokens?: number;
  readonly nearSoft?: boolean;
  readonly signal?: AbortSignal;
};

const stepRunnerOf = (behavior: StepBehavior) => {
  const state = {
    index: 0,
    tokens: behavior.tokens ?? 0,
    nearSoft: behavior.nearSoft ?? false,
    requests: 0,
    resets: 0,
    wrapUps: 0,
    finalizes: 0,
    toolCalls: [] as readonly { readonly id: string; readonly name: string; readonly arguments: Record<string, unknown> }[],
    results: [] as readonly { readonly toolName: string; readonly ok: boolean; readonly fingerprint: string }[],
    context: undefined as { readonly prefixReuseRatio?: number } | undefined,
    usage: undefined as { readonly promptTokens?: number; readonly cachedPromptTokens?: number } | undefined,
    gap: undefined as number | undefined,
  };
  const runner = {
    run: async (): Promise<StepOutcome> => {
      const thrown = behavior.throwError?.(state.index);
      state.index += 1;
      if (thrown !== undefined) throw thrown;
      behavior.onRun?.();
      state.requests += 1;
      return behavior.outcomes?.[state.index - 1] ?? 'empty';
    },
    finalize: async (): Promise<string | undefined> => {
      state.finalizes += 1;
      return behavior.finalizeText;
    },
    configureBudget: (): void => {},
    invokeAuxiliaryModel: async (): Promise<never> => {
      throw new Error('not used');
    },
    resetStream: (): void => {
      state.resets += 1;
    },
    enterBudgetWrapUp: (): void => {
      state.wrapUps += 1;
    },
    rewindCompactionState: (): void => {},
    get measuredTokensOfTurn(): number {
      return state.tokens;
    },
    get nearSoftTokenBudget(): boolean {
      return state.nearSoft;
    },
    get usageOfLastStep(): { readonly promptTokens?: number } | undefined {
      return state.usage;
    },
    get contextOfLastStep(): { readonly prefixReuseRatio?: number } | undefined {
      return state.context;
    },
    get toolCallsOfLastStep(): readonly { readonly id: string; readonly name: string; readonly arguments: Record<string, unknown> }[] {
      return state.toolCalls;
    },
    get toolResultsOfLastStep(): readonly { readonly toolName: string; readonly ok: boolean; readonly fingerprint: string }[] {
      return state.results;
    },
    get gapOfLastStep(): number | undefined {
      return state.gap;
    },
    get completedRequests(): number {
      return state.requests;
    },
    get budgetReadoutOfTurn(): undefined {
      return undefined;
    },
  };
  return { runner: runner as unknown as StepRunner, state };
};

const contextOf = (signal?: AbortSignal): ToolContext =>
  ({ sessionId: 'session-1', workspaceRoot: '/ws', ...(signal !== undefined ? { signal } : {}) }) as ToolContext;

const runnerOf = (
  step: StepRunner,
  recorder: SessionRecorder,
  input: {
    readonly maxSteps: number;
    readonly tokenBudget?: number;
    readonly softTokenBudget?: number;
    readonly loopGuard?: unknown;
    readonly turnCostEnvelope?: TurnCostEnvelope;
    readonly steering?: () => { readonly text: string; readonly images?: unknown; readonly files?: unknown } | undefined;
    readonly services?: unknown;
    readonly completion?: unknown;
  },
): TurnRunner =>
  new TurnRunner({
    stepRunner: step,
    recorder,
    policy: TurnPolicy.of({
      maxSteps: input.maxSteps,
      ...(input.tokenBudget !== undefined ? { tokenBudget: input.tokenBudget } : {}),
      ...(input.softTokenBudget !== undefined ? { softTokenBudget: input.softTokenBudget } : {}),
      ...(input.loopGuard !== undefined ? { loopGuard: input.loopGuard as never } : {}),
      ...(input.turnCostEnvelope !== undefined ? { turnCostEnvelope: input.turnCostEnvelope } : {}),
    }),
    ...(input.services !== undefined ? { services: input.services as never } : {}),
    ...(input.completion !== undefined ? { completion: input.completion as never } : {}),
    ...(input.steering !== undefined ? { steering: input.steering as never } : {}),
  });

test('turn-runner-empty-stall：连续空响应达 3 次止损，finalize 兜底文本与截断如实上报', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const { runner, state } = stepRunnerOf({ outcomes: ['empty', 'empty', 'empty', 'text'], finalizeText: 'handoff' });
  const outcome = await runnerOf(runner, recorder, { maxSteps: 0 }).run(contextOf());
  assert.equal(outcome.steps, 3);
  assert.equal(outcome.truncated, true);
  assert.equal(outcome.finalText, 'handoff');
  assert.equal(state.finalizes, 1);
});

test('turn-runner-budget：BudgetExceeded/TokenBudgetExceeded 转结构化止损，不硬崩', async () => {
  // R3-U1：USD 预算熔断与 token 预算必须分开归因（旧实现一律记 token_budget）。
  for (const [error, expectedStop] of [
    [new BudgetExceededError('over', { limitUsd: 1, spentUsd: 2, model: 'm' }), 'usd_budget'],
    [new TokenBudgetExceededError(10, 20), 'token_budget'],
  ] as const) {
    const log = new AppendOnlyEventLog();
    const recorder = recorderOf(log);
    const { runner } = stepRunnerOf({ throwError: () => error, finalizeText: 'fallback' });
    const outcome = await runnerOf(runner, recorder, { maxSteps: 0 }).run(contextOf());
    assert.equal(outcome.truncated, true);
    assert.equal(outcome.stopReason, expectedStop, `停止原因必须如实归因：${expectedStop}`);
    assert.ok(log.byType('system').length > 0);
  }
});

test('turn-runner-retry：可重试 ModelCallError 步级重试直至成功，并记录尝试次数', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const retryable = new ModelCallError('429', { status: 429, retryable: true });
  const { runner, state } = stepRunnerOf({
    throwError: (index) => (index < 2 ? retryable : undefined),
    outcomes: ['text', 'text', 'text'],
  });
  const outcome = await runnerOf(runner, recorder, { maxSteps: 0 }).run(contextOf());
  assert.equal(outcome.truncated, false);
  assert.equal(outcome.steps, 1);
  assert.equal(state.resets, 2);
});

test('turn-runner-retry-exhausted：重试预算耗尽后异常向上抛', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const retryable = new ModelCallError('503', { status: 503, retryable: true });
  const { runner } = stepRunnerOf({ throwError: () => retryable });
  await assert.rejects(() => runnerOf(runner, recorder, { maxSteps: 0 }).run(contextOf()), /503/u);
});

test('turn-runner-cancel：回合起点已取消 ⇒ CancelledError（不进入步循环）', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const controller = new AbortController();
  controller.abort();
  const { runner, state } = stepRunnerOf({});
  await assert.rejects(
    () => runnerOf(runner, recorder, { maxSteps: 0 }).run(contextOf(controller.signal)),
    CancelledError,
  );
  assert.equal(state.index, 0);
});

test('turn-runner-steering：步边界消费一条插话后继续；下一条文本才算完成', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const items = [{ text: '插一句', images: [], files: [] }];
  const { runner } = stepRunnerOf({ outcomes: ['text', 'text'] });
  const outcome = await runnerOf(runner, recorder, {
    maxSteps: 0,
    steering: () => items.shift(),
  }).run(contextOf());
  assert.equal(outcome.steps, 2);
  assert.equal(outcome.truncated, false);
  const users = log.byType('user');
  assert.ok(users.some((event) => (event.payload as { content?: string }).content === '插一句'));
});

test('turn-runner-loopguard-nudge/abort：纠偏同违规只发一次；abort 立即熔断', async () => {
  const nudgeLog = new AppendOnlyEventLog();
  const nudges: string[] = [];
  const nudgeGuard = {
    observe: () => ({ kind: 'nudge' as const, violation: 'repeat', message: '换个方法' }),
  };
  const { runner } = stepRunnerOf({ outcomes: ['tool', 'tool', 'tool'] });
  const nudgeOutcome = await runnerOf(runner, recorderOf(nudgeLog), {
    maxSteps: 3,
    loopGuard: nudgeGuard,
  }).run(contextOf());
  void nudges;
  assert.equal(nudgeOutcome.truncated, true);
  assert.equal(nudgeLog.byType('user').length, 1, '同违规每回合只 nudge 一次');

  const abortLog = new AppendOnlyEventLog();
  const abortGuard = { observe: () => ({ kind: 'abort' as const, violation: 'cycle' }) };
  const { runner: abortRunner } = stepRunnerOf({ outcomes: ['tool', 'tool'] });
  const abortOutcome = await runnerOf(abortRunner, recorderOf(abortLog), {
    maxSteps: 3,
    loopGuard: abortGuard,
  }).run(contextOf());
  assert.equal(abortOutcome.aborted, true);
  assert.equal(abortOutcome.steps, 1);
});

test('turn-runner-soft-budget：软预算只提醒一次并进入收尾模式', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const { runner, state } = stepRunnerOf({ outcomes: ['text'], tokens: 100 });
  const outcome = await runnerOf(runner, recorder, { maxSteps: 0, softTokenBudget: 50 }).run(contextOf());
  assert.equal(outcome.truncated, false);
  assert.equal(state.wrapUps, 1);
  assert.ok(log.byType('system').some((event) => (event.payload as { content?: string }).content?.includes('100')));
});

test('turn-runner-hard-budget：硬预算到点停止步进并如实标记截断', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const { runner } = stepRunnerOf({ outcomes: ['empty'], tokens: 100 });
  const outcome = await runnerOf(runner, recorder, { maxSteps: 0, tokenBudget: 50 }).run(contextOf());
  assert.equal(outcome.truncated, true);
  assert.equal(outcome.steps, 1);
});

test('turn-runner-cost-envelope：成本信封超限停止并写事件', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  let reads = 0;
  const signal = {
    get spentUsd(): number {
      reads += 1;
      return reads === 1 ? 0 : 10;
    },
  };
  const envelope = new TurnCostEnvelope(signal, 5);
  const { runner, state } = stepRunnerOf({ outcomes: ['empty'] });
  const outcome = await runnerOf(runner, recorder, {
    maxSteps: 0,
    turnCostEnvelope: envelope,
  }).run(contextOf());
  assert.equal(outcome.truncated, true);
  // 2026-12-12 CR P2-2：成本信封熔断必须归因为 cost_envelope（旧实现记成 token_budget）。
  assert.equal(outcome.stopReason, 'cost_envelope');
  assert.equal(state.finalizes, 0);
  assert.ok(log.byType('system').length > 0);
});

test('turn-runner-services：每步写盘/变更追踪/自动检查点/记忆蒸馏与 workflow 沉淀', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  recorder.user('任务：修复 bug');
  const calls = {
    scheduled: 0,
    flushed: 0,
    disposed: 0,
    resets: 0,
    snapshots: 0,
    consolidates: 0,
    remembers: 0,
  };
  const services = {
    persister: {
      schedule: () => {
        calls.scheduled += 1;
      },
      flush: async () => {
        calls.flushed += 1;
      },
      dispose: () => {
        calls.disposed += 1;
      },
    },
    turnDiff: {
      hasBaseline: () => false,
      recordBaseline: () => {},
      noteWrite: () => {},
      invalidate: () => {},
      changedCount: () => 0,
      getUnifiedDiff: () => 'diff --git a/x',
      reset: () => {
        calls.resets += 1;
      },
    },
    autoCheckpoints: {
      snapshot: async () => {
        calls.snapshots += 1;
      },
    },
    longTerm: memoryOf([]),
    extractor: {
      name: 'fake-extractor',
      consolidate: async () => {
        calls.consolidates += 1;
        return 0;
      },
    },
    workflowMemory: {
      remember: async () => {
        calls.remembers += 1;
      },
      recall: async () => [],
    },
  };
  const { runner } = stepRunnerOf({ outcomes: Array.from({ length: 20 }, () => 'tool' as const) });
  runner.consolidateMemory = async (extractor) => { await extractor.consolidate(log.all(), recorder.sessionId()); };
  const outcome = await runnerOf(runner, recorder, { maxSteps: 20, services }).run(contextOf());
  assert.equal(outcome.steps, 20);
  assert.ok(calls.scheduled >= 20);
  // 2026-12-12 CR P0-1：flush/dispose 归 `AgentSessionRuntime.finish`（在 turn_diff / 记忆事件
  // 之后统一收尾），`TurnRunner` 不再自己 flush+dispose——否则尾事件永不落盘。
  assert.equal(calls.flushed, 0);
  assert.equal(calls.disposed, 0);
  assert.ok(calls.snapshots >= 1);
  assert.ok(calls.resets >= 1);
  assert.equal(calls.consolidates, 1, '回合末蒸馏一次');
});

test('turn-runner-final-text：自然收敛且有本回合 assistant 文本时直接复用，不再 finalize', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const { runner, state } = stepRunnerOf({
    outcomes: ['text'],
    finalizeText: 'ignored',
    onRun: () => {
      recorder.assistant('本回合答案');
    },
  });
  const outcome = await runnerOf(runner, recorder, { maxSteps: 0 }).run(contextOf());
  assert.equal(outcome.finalText, '本回合答案');
  assert.equal(state.finalizes, 0);
});

test('turn-runner-readouts：每步完成请求才捕获缓存读数', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf(log);
  const { runner, state } = stepRunnerOf({ outcomes: ['empty', 'empty', 'empty'] });
  state.context = { prefixReuseRatio: 0.5 };
  state.usage = { promptTokens: 10, cachedPromptTokens: 4 };
  state.gap = 12;
  const turnRunner = runnerOf(runner, recorder, { maxSteps: 2 });
  await turnRunner.run(contextOf());
  assert.equal(turnRunner.readoutsOfTurn.length, 2);
  assert.equal(turnRunner.readoutsOfTurn[0]?.prefixReuseRatio, 0.5);
  assert.equal(turnRunner.readoutsOfTurn[0]?.cachedPromptTokens, 4);
  assert.equal(turnRunner.budgetReadoutOfTurn, undefined);
});
