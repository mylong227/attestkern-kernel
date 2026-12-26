/**
 * cov-300b 补测：`src/kernel/core/stepRunner.ts`（rows10：0 语句 / 18 分支 / 1 函数）。
 *
 * 口径：直接构造 StepRunner（端口全部注入桩），逐条走「模型输出形态 / 续写 / 恢复 /
 * 兜底收尾 / 派生用量」路径；不触网、不起子进程、不写盘。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelOutput, ModelPort, ModelRequest } from '../../../../src/contracts/ports/model/model.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import { ModelCallError } from '../../../../src/contracts/errors/modelCallError.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { StepRunner } from '../../../../src/kernel/composition/stepRunner.ts';
import type { StepRunnerDeps } from '../../../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import { TokenBudgetExceededError } from '../../../../src/kernel/core/turn/tokenBudgetExceededError.ts';
import { ContextCompactor } from '../../../../src/kernel/context/compaction/contextCompactor.ts';
import { RepoMapContextEngine } from '../../../../src/kernel/context/repoMap/repoMapContextEngine.ts';

const sessionId = 'cov-300b-steprunner';

/** 顺序吐出预设结果的模型端口（Error 项按抛错处理）。 */
const modelOf = (name: string, items: readonly (ModelOutput | Error)[]): ModelPort & { calls: ModelRequest[] } => {
  const calls: ModelRequest[] = [];
  let index = 0;
  return {
    name,
    calls,
    generate: async (request: ModelRequest): Promise<ModelOutput> => {
      calls.push(request);
      const item = items[Math.min(index, items.length - 1)];
      index += 1;
      if (item === undefined) throw new Error('empty script');
      if (item instanceof Error) throw item;
      return item;
    },
  };
};

/** 工具端口桩：把上下文里的派生用量回灌（覆盖 `onDerivedUsage` 箭头）。 */
const toolPortOf = (): ToolPort => ({
  name: 'cov-tools',
  list: () => [
    { name: 'run_subagent', description: '派生用量。', parameters: { type: 'object', properties: {} } },
  ],
  execute: async (call, context) => {
    context.onDerivedUsage?.(7);
    return { callId: call.id, ok: true, output: 'ok' };
  },
});

/** 记录器：额外尾部追加异形事件（只为覆盖历史载荷防御分支）。 */
class ExtraEventsRecorder extends SessionRecorder {
  private readonly extra: readonly SessionEvent[] = [];

  /** @param event 追加一条仅在 `allEvents` 尾部可见的事件。 */
  public pushExtra(event: SessionEvent): void {
    (this.extra as SessionEvent[]).push(event);
  }

  public override allEvents(): readonly SessionEvent[] {
    return [...super.allEvents(), ...this.extra];
  }
}

interface Harness {
  readonly runner: StepRunner;
  readonly recorder: SessionRecorder;
  readonly model: ModelPort & { calls: ModelRequest[] };
}

/** 组装一个最小 StepRunner。 */
const harnessOf = (
  items: readonly (ModelOutput | Error)[],
  patch: Partial<StepRunnerDeps> = {},
  recorderOf?: (log: AppendOnlyEventLog) => SessionRecorder,
): Harness => {
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf?.(log) ?? new SessionRecorder(log, new SilentEventPort(), sessionId);
  recorder.user('跑一步。');
  const model = modelOf('executor', items);
  const deps: StepRunnerDeps = {
    model,
    tools: toolPortOf(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId,
    ...patch,
  };
  return { runner: new StepRunner(deps), recorder, model };
};

/** 工具调用结果输出。 */
const toolOutputOf = (text?: string, reasoning?: string): ModelOutput => ({
  ...(text === undefined ? {} : { text }),
  ...(reasoning === undefined ? {} : { reasoning }),
  toolCalls: [{ id: 'call-1', name: 'run_subagent', arguments: {} }],
});

test('run：text 步的推理来源（thinking 优先 / reasoning 回退）与空响应', async () => {
  const thinking = harnessOf([{ text: '答案', thinking: { text: '思维链', signature: 'sig-1' } }]);
  assert.equal(await thinking.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');

  const reasoning = harnessOf([{ text: '答案', reasoning: '回退推理' }]);
  assert.equal(await reasoning.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');

  const empty = harnessOf([{}]);
  assert.equal(await empty.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'empty');
  assert.deepEqual(empty.runner.toolCallsOfLastStep, []);
});

test('run：工具步保留同一 step 文本，thinking/reasoning 两种来源都落 assistant', async () => {
  const withThinking = harnessOf([toolOutputOf('先说明', undefined)]);
  const withReasoning = harnessOf([toolOutputOf('先说明', '推理')]);
  const withSignature = harnessOf([
    {
      text: '先说明',
      thinking: { text: '思维链', signature: 'sig-2' },
      toolCalls: [{ id: 'call-1', name: 'run_subagent', arguments: {} }],
    },
  ]);
  for (const harness of [withThinking, withReasoning, withSignature]) {
    assert.equal(await harness.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'tool');
    assert.equal(harness.runner.completedRequests, 1);
  }
});

test('run：无 text 的工具步不落 assistant；派生用量回灌回合账本', async () => {
  const harness = harnessOf([
    { toolCalls: [{ id: 'call-1', name: 'run_subagent', arguments: {} }] },
  ]);
  assert.equal(await harness.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'tool');
  assert.equal(harness.runner.completedRequests, 1);
  assert.equal(harness.runner.measuredTokensOfTurn, 7, 'onDerivedUsage 必须回灌回合账本');
});

test('collectToolResults：异形 payload（缺 callId / 非字符串 / 重复）被安全跳过', async () => {
  const harness = harnessOf(
    [{ toolCalls: [
      { id: 'call-1', name: 'run_subagent', arguments: {} },
      { id: 'call-2', name: 'run_subagent', arguments: {} },
    ] }],
    {},
    (log) => {
      const recorder = new ExtraEventsRecorder(log, new SilentEventPort(), sessionId);
      const eventOf = (id: string, payload: unknown): SessionEvent => ({
        id,
        type: 'tool_result',
        sessionId,
        timestamp: '2026-01-01T00:00:00.000Z',
        payload: payload as never,
      });
      recorder.pushExtra(eventOf('x1', { callId: 'other', ok: true }));
      recorder.pushExtra(eventOf('x2', { ok: true }));
      recorder.pushExtra(eventOf('x3', { callId: 42, ok: true }));
      recorder.pushExtra(eventOf('x4', { callId: 'call-1', ok: true }));
      recorder.pushExtra(eventOf('x5', { callId: 'call-1', ok: true, output: 'first' }));
      return recorder;
    },
  );
  await harness.runner.run({ sessionId, workspaceRoot: process.cwd() });
  const results = harness.runner.toolResultsOfLastStep;
  assert.equal(results.length, 2);
  assert.equal(results.some((result) => result.name === 'run_subagent'), true);
});

test('run：截断续写——空文本 + 工具调用继续，下一段 text 合并', async () => {
  const harness = harnessOf([
    { finishReason: 'length', toolCalls: [{ id: 'partial', name: 'run_subagent', arguments: {} }] },
    { text: '续写完成' },
  ]);
  assert.equal(await harness.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');
  assert.equal(harness.model.calls.length, 2);
  assert.equal(harness.model.calls[1]?.messages.at(-1)?.role, 'user');
});

test('run：截断续写带 thinking signature 与两段推理拼接', async () => {
  const harness = harnessOf([
    { finishReason: 'length', text: '半截', thinking: { text: '第一段推理', signature: 'sig-3' } },
    { text: '后半', reasoning: '第二段推理' },
  ]);
  assert.equal(await harness.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');
  const continuation = harness.model.calls[1]?.messages.at(-2);
  assert.equal(continuation?.role, 'assistant');
  assert.equal(continuation?.reasoningContent, '第一段推理');
  assert.equal(continuation?.reasoningSignature, 'sig-3');
});

test('run：续写次数用尽仍截断 ⇒ 丢弃半截工具调用（不再执行）', async () => {
  const harness = harnessOf(
    [{
      finishReason: 'length',
      text: '半截',
      toolCalls: [{ id: 'call-half', name: 'run_subagent', arguments: {} }],
    }],
    { maxOutputRecoveries: 0 },
  );
  assert.equal(await harness.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');
  assert.deepEqual(harness.runner.toolCallsOfLastStep, []);
});

test('invokeWithRecovery：prompt-too-long ⇒ 强制压缩后重试（非预算路径）', async () => {
  const harness = harnessOf([
    new ModelCallError('bad request', {
      status: 400,
      retryable: false,
      responseBody: 'maximum context length exceeded',
    }),
    { text: '压缩后成功' },
  ], { compactor: new ContextCompactor({ maxTokens: 100_000, keepRecent: 2 }) });
  assert.equal(await harness.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');
  assert.equal(harness.model.calls.length, 2);
});

test('invokeWithRecovery：预算熔断 ⇒ 强制压缩后仍按预算拒绝', async () => {
  const harness = harnessOf([{ text: '不应到达' }], {
    compactor: new ContextCompactor({ maxTokens: 100_000, keepRecent: 2 }),
  });
  harness.runner.configureBudget(1, 0);
  await assert.rejects(
    harness.runner.run({ sessionId, workspaceRoot: process.cwd() }),
    TokenBudgetExceededError,
  );
});

test('invokeWithRecovery：过载错误切备用模型；其它错误原样上抛', async () => {
  const fallback = modelOf('fallback', [{ text: '备用模型答复' }]);
  const overload = harnessOf([
    new ModelCallError('overloaded', { status: 503, retryable: true }),
  ], { fallbackModel: fallback });
  assert.equal(await overload.runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');
  assert.equal(fallback.calls.length, 1);

  const generic = harnessOf([new Error('boom')]);
  await assert.rejects(generic.runner.run({ sessionId, workspaceRoot: process.cwd() }), /boom/u);

  const serverError = harnessOf([new ModelCallError('server', { status: 500, retryable: true })]);
  await assert.rejects(
    serverError.runner.run({ sessionId, workspaceRoot: process.cwd() }),
    ModelCallError,
  );
});

test('run：二次请求产生前缀复用率（snapshot 的 prefixReuseRatio 分支）', async () => {
  const harness = harnessOf([{ text: '一' }, { text: '二' }]);
  await harness.runner.run({ sessionId, workspaceRoot: process.cwd() });
  await harness.runner.run({ sessionId, workspaceRoot: process.cwd() });
  const snapshot = harness.runner.contextOfLastStep;
  assert.equal(typeof snapshot?.prefixReuseRatio, 'number');
});

test('finalize：thinking/reasoning 两种来源与空白答复（undefined）', async () => {
  const thinking = harnessOf([{ text: '兜底', thinking: { text: '兜底推理', signature: 'sig-4' } }]);
  assert.equal(await thinking.runner.finalize(), '兜底');

  const reasoning = harnessOf([{ text: '兜底二', reasoning: '兜底回退' }]);
  assert.equal(await reasoning.runner.finalize(), '兜底二');

  const blank = harnessOf([{ text: '   ' }]);
  assert.equal(await blank.runner.finalize(), undefined);
});

test('finalize：模型无视交接仍调工具 ⇒ 无工具重试一次并入账两段用量', async () => {
  const harness = harnessOf([
    { toolCalls: [{ id: 'call-1', name: 'run_subagent', arguments: {} }] },
    { text: '第二次答复', usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 } },
  ]);
  assert.equal(await harness.runner.finalize(), '第二次答复');
  assert.equal(harness.model.calls.length, 2);
  assert.equal(harness.model.calls[1]?.tools.length, 0);
  assert.equal(harness.runner.usageOfLastStep?.totalTokens, 5);
});

test('finalize：取消上抛（CancelledError），不吞成正常收尾', async () => {
  const controller = new AbortController();
  const harness = harnessOf([{ text: 'x' }], { signal: controller.signal });
  controller.abort('user');
  await assert.rejects(harness.runner.finalize());
});

test('finalize：非取消异常留痕后返回 undefined', async () => {
  const harness = harnessOf([new Error('finalize boom')]);
  assert.equal(await harness.runner.finalize(), undefined);
});
