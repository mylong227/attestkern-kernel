/**
 * M88：兜底摘要请求**沿用主请求的工具数组**（provider 前缀缓存连续性）。
 *
 * provider 序列化 prompt 中 tools 位于 system 与全部消息之前——tools 变一个字节，可复用
 * 前缀就从 0 算起。`finalize` 兜底请求是整个会话最大的 prompt；旧实现传 `tools: []`，
 * tools+system+历史全段按全价重算。现在沿用主请求同一数组；交接指令已明示「不要再调用
 * 工具」，模型仍试图调工具时按原口径（无工具）回退一次——兜底语义（必然拿到文本或
 * undefined）不变，两次用量都如实入账。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { StepRunner } from '../../src/kernel/composition/stepRunner.ts';
import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';
import { TurnPolicy } from '../../src/kernel/core/turn/turnPolicy.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import { HarnessTexts } from '../../src/kernel/core/harnessTexts/harnessTexts.ts';
import { ContextCompactor } from '../../src/kernel/context/compaction/contextCompactor.ts';
import { TokenEstimator } from '../../src/foundation/tokenEstimator.ts';
import { TokenBudgetExceededError } from '../../src/kernel/core/turn/tokenBudgetExceededError.ts';
import { SessionProjector } from '../../src/kernel/workbench/projectSession/sessionProjector.ts';
import { ReviewDiffTool } from '../../src/kernel/adapters/tool/verify/reviewDiffTool.ts';
import { TurnDiffTracker } from '../../src/kernel/core/turnDiffTracker.ts';
import { CancelledError } from '../../src/foundation/cancelledError.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';

/** 兜底交接指令（判别「兜底请求 vs 主步请求」的唯一锚点：末条消息内容）。 */
const HANDOFF = HarnessTexts.runtime('finalizeHandoffPrompt');

test('连续截断的续写分别保留每次响应的思考内容和签名', async () => {
  const sessionId = 'continuation-reasoning';
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);
  recorder.user('继续完成回答。');
  const requests: ModelRequest[] = [];
  const step = new StepRunner({
    model: { name: 'truncated-thinking', generate: async (request) => {
      requests.push(request);
      const count = requests.length;
      return { text: `part-${count}`, reasoning: `reason-${count}`, reasoningSignature: `sig-${count}`,
        finishReason: count < 3 ? 'length' : 'stop' };
    } }, tools: new SingleToolPort(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(), recorder, sessionId,
  });
  assert.equal(await step.run({ sessionId, workspaceRoot: process.cwd() }), 'text');
  assert.equal(requests.length, 3);
  const history = requests[2]?.messages.filter((message) => message.role === 'assistant');
  assert.deepEqual(history?.map((message) => [message.reasoningContent, message.reasoningSignature]),
    [['reason-1', 'sig-1'], ['reason-2', 'sig-2']]);
});

test('自动审查计入回合用量，剩余预算不足时不发送，取消信号贯通审查', async () => {
  for (const mode of ['metered', 'unaffordable', 'cancelled'] as const) {
    const sessionId = `review-${mode}`;
    const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);
    recorder.user('修复 x.ts 并验证。');
    const diff = new TurnDiffTracker();
    const controller = new AbortController();
    let reviewCalls = 0;
    const reviewer = new ReviewDiffTool({ name: 'separate-review-model', generate: async (request) => {
      reviewCalls += 1;
      assert.equal(request.signal, controller.signal);
      assert.equal(request.role, 'reviewer');
      if (mode === 'cancelled') controller.abort('user');
      return { text: '[]', usage: { promptTokens: 50, completionTokens: 5, totalTokens: 55 } };
    } });
    const stepRunner = new StepRunner({
      model: { name: 'executor', generate: async () => {
        diff.recordBaseline(sessionId, 'x.ts', 'old');
        diff.noteWrite(sessionId, 'x.ts', mode === 'unaffordable' ? 'x'.repeat(20_000) : 'new');
        return { text: '已修复 x.ts。', usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 } };
      } },
      tools: new SingleToolPort(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
      repoMapContext: new RepoMapContextEngine(), recorder, sessionId, signal: controller.signal,
    });
    const runner = new TurnRunner({ stepRunner, recorder, services: { turnDiff: diff }, completion: { reviewer },
      policy: TurnPolicy.of({ maxSteps: 2, tokenBudget: 10_000, softTokenBudget: 0 }) });
    const running = runner.run({ sessionId, workspaceRoot: process.cwd(), signal: controller.signal });
    if (mode === 'cancelled') await assert.rejects(running, CancelledError);
    else {
      const result = await running;
      assert.equal(result.usageTokens, mode === 'metered' ? 75 : 20);
      assert.equal(stepRunner.usageOfLastStep?.totalTokens, 20, '审查不能覆盖主请求读数');
    }
    assert.equal(reviewCalls, mode === 'unaffordable' ? 0 : 1);
  }
});

test('显式 review_diff 工具同样使用宿主预算，忽略调用方伪造的入口', async () => {
  const sessionId = 'explicit-review';
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);
  recorder.user('审查当前修改。');
  let reviews = 0;
  const review = new ReviewDiffTool({ name: 'reviewer', generate: async () => {
    reviews += 1;
    return { text: '[]', usage: { promptTokens: 30, completionTokens: 5, totalTokens: 35 } };
  } });
  let steps = 0;
  const tools: ToolPort = { name: 'review-tools', list: () => [review.definition],
    execute: async (call: ToolCall, context: ToolContext) => review.handle(call, context) };
  const stepRunner = new StepRunner({
    model: { name: 'executor', generate: async () => {
      steps += 1;
      return { ...(steps === 1 ? { toolCalls: [{ id: 'review-1', name: review.definition.name,
        arguments: { diff: '+ changed', goal: '检查修改' } }] } : { text: '完成。' }),
        usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 } };
    } }, tools, approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(), recorder, sessionId,
  });
  const runner = new TurnRunner({ stepRunner, recorder, policy: TurnPolicy.of({ maxSteps: 2, tokenBudget: 10_000, softTokenBudget: 0 }) });
  const result = await runner.run({ sessionId, workspaceRoot: process.cwd(), invokeModel: async () => {
    assert.fail('工具上下文不得绕过宿主入口');
  } });
  assert.equal(reviews, 1);
  assert.equal(result.usageTokens, 75);
});

test('并发辅助请求不能同时花费同一份回合余额', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'concurrent-review');
  const stepRunner = new StepRunner({ model: { name: 'unused', generate: async () => ({}) },
    tools: new SingleToolPort(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(), recorder, sessionId: 'concurrent-review' });
  stepRunner.configureBudget(100, 0);
  const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [] };
  let calls = 0;
  const model: ModelPort = { name: 'auxiliary', generate: async () => {
    calls += 1;
    return { usage: { promptTokens: 70, completionTokens: 10, totalTokens: 80 } };
  } };
  const results = await Promise.allSettled([stepRunner.invokeAuxiliaryModel(model, request), stepRunner.invokeAuxiliaryModel(model, request)]);
  assert.equal(results[0]?.status, 'fulfilled');
  assert.equal(results[1]?.status, 'rejected');
  assert.equal(calls, 1);
  assert.equal(stepRunner.measuredTokensOfTurn, 80);
});

test('模型失败前返回的用量进入回合事件和余额，不能清零后继续调用', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'failed-usage');
  const step = new StepRunner({ model: { name: 'unused', generate: async () => ({}) },
    tools: new SingleToolPort(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(), recorder, sessionId: 'failed-usage' });
  step.configureBudget(100, 0);
  let calls = 0;
  const model: ModelPort = { name: 'failed-model', generate: async () => {
    calls += 1;
    throw new ModelCallError('invalid request', { status: 400, retryable: false,
      usage: { promptTokens: 70, completionTokens: 10, totalTokens: 80 } });
  } };
  const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [] };
  await assert.rejects(step.invokeAuxiliaryModel(model, request), ModelCallError);
  await assert.rejects(step.invokeAuxiliaryModel(model, request), TokenBudgetExceededError);
  assert.equal(calls, 1);
  assert.equal(step.measuredTokensOfTurn, 80);
  const event = recorder.allEvents().find((entry) => entry.type === 'model');
  assert.equal((event?.payload as { usage?: { totalTokens: number } }).usage?.totalTokens, 80);
});

test('阻断审查异常或无法解析时不能报告核验通过', async () => {
  for (const fails of [true, false]) {
    const sessionId = `blocked-review-${fails}`;
    const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);
    recorder.user('修复 x.ts。');
    const diff = new TurnDiffTracker();
    const stepRunner = new StepRunner({
      model: { name: 'executor', generate: async () => {
        diff.recordBaseline(sessionId, 'x.ts', 'old');
        diff.noteWrite(sessionId, 'x.ts', 'new');
        return { text: '完成 x.ts。' };
      } }, tools: new SingleToolPort(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
      repoMapContext: new RepoMapContextEngine(), recorder, sessionId,
    });
    const reviewer = new ReviewDiffTool({ name: 'reviewer', generate: async () => {
      if (fails) throw new Error('review unavailable');
      return { text: 'not JSON' };
    } });
    const runner = new TurnRunner({ stepRunner, recorder, services: { turnDiff: diff },
      completion: { reviewer, reviewBlock: true }, policy: TurnPolicy.of({ maxSteps: 1 }) });
    const result = await runner.run({ sessionId, workspaceRoot: process.cwd() });
    assert.equal(result.verificationState, 'failed');
    assert.equal(result.truncated, true);
  }
});

/** 单工具目录：让主请求的 tools 数组非空（沿用判据的前提）。 */
class SingleToolPort implements ToolPort {
  public readonly name = 'single-tool';

  /** @returns 单个最小工具定义。 */
  public list(): readonly never[] {
    return [];
  }

  /** @returns 单个最小工具定义（`listDirect` 优先读取）。 */
  public listDirect(): readonly ToolDefinition[] {
    const tool: ToolDefinition = {
      name: 'read_file',
      description: '读取文件内容。',
      parameters: { type: 'object', properties: {} },
    };
    return [tool];
  }

  /**
   * @param call 工具调用。
   * @returns 成功结果。
   */
  public async execute(call: ToolCall): Promise<ToolResult> {
    return { callId: call.id, ok: true, output: 'ok' };
  }
}

/** 判别请求是否为兜底摘要（末条 user 消息内容 = 交接指令）。 */
const isFinalizeRequest = (request: ModelRequest): boolean => {
  const last = request.messages[request.messages.length - 1];
  return last?.role === 'user' && last.content === HANDOFF;
};

interface CapturedRequest {
  readonly tools: ReadonlyArray<{ readonly name: string }>;
  readonly finalize: boolean;
}

/** 记录请求形态的假模型：主步空响应，兜底请求按脚本应答。 */
class ScriptedModel implements ModelPort {
  public readonly name = 'scripted-finalize';
  /** 收到的全部请求形态（tools 长度 + 是否兜底）。 */
  public readonly requests: CapturedRequest[] = [];
  /** 兜底请求（带 tools）应答脚本：'text' 直接产出文本；'tools' 违规发起工具调用。 */
  public finalizeBehavior: 'text' | 'tools' = 'text';

  /**
   * @param request 模型请求。
   * @returns 主步空响应；兜底请求按脚本应答。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    this.requests.push({ tools: request.tools, finalize: isFinalizeRequest(request) });
    if (!isFinalizeRequest(request)) {
      return {};
    }
    // 「违规调工具」只模拟带工具的兜底请求；回退段（tools 为空）模拟模型只能输出文本。
    if (this.finalizeBehavior === 'tools' && request.tools.length > 0) {
      const call: ToolCall = { id: 'call-finalize-1', name: 'read_file', arguments: {} };
      return { toolCalls: [call] };
    }
    return { text: '兜底结论：任务已完成。' };
  }
}

/** 组装 StepRunner + TurnRunner（主步恒空响应 → 跑满 maxSteps → 兜底摘要）。 */
const rigOf = (
  recorder: SessionRecorder,
  model: ModelPort,
): { readonly running: Promise<unknown>; readonly runner: TurnRunner } => {
  const stepRunner = new StepRunner({
    model,
    tools: new SingleToolPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId: 's-finalize-tools',
  });
  const runner = new TurnRunner({ stepRunner, recorder, policy: TurnPolicy.of({ maxSteps: 2 }) });
  return {
    runner,
    running: runner.run({ sessionId: 's-finalize-tools', workspaceRoot: process.cwd() }),
  };
};

test('兜底摘要沿用主请求的 tools 数组：模型直接产出文本 ⇒ 单次调用、前缀连续', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 's-finalize-tools');
  const model = new ScriptedModel();
  model.finalizeBehavior = 'text';
  const { running } = rigOf(recorder, model);
  await running;

  const finalizeRequests = model.requests.filter((request) => request.finalize);
  assert.equal(finalizeRequests.length, 1, '模型直接产出文本时兜底只发一次请求');
  assert.equal(finalizeRequests[0]?.tools.length, 1, '兜底请求必须沿用主请求的工具数组（非空）');
  const assistant = log
    .all()
    .find((event) => event.type === 'assistant' && String((event.payload as { content?: string }).content ?? '').includes('兜底结论'));
  assert.ok(assistant !== undefined, '兜底文本必须落事件流');
});

test('工具前的计划不能代替中断后的交接，交接用量计入且仍报告未完成', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 's-finalize-tools');
  const requests: ModelRequest[] = [];
  const model: ModelPort = { name: 'interrupted-plan', generate: async (request) => {
    requests.push(request);
    return isFinalizeRequest(request)
      ? { text: '只完成了读取，修改尚未完成。', usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 } }
      : { text: '我先读取文件。', toolCalls: [{ id: `read-${requests.length}`, name: 'read_file', arguments: {} }], usage: { promptTokens: 6, completionTokens: 4, totalTokens: 10 } };
  } };
  const { running } = rigOf(recorder, model);
  const result = await running as { finalText: string; truncated: boolean; usageTokens: number };
  assert.equal(result.finalText, '只完成了读取，修改尚未完成。');
  assert.equal(result.truncated, true);
  assert.equal(result.usageTokens, 25);
  assert.equal(requests.filter(isFinalizeRequest).length, 1);
});

test('交接请求失败时不返回旧计划，正常结论不会多发交接请求', async () => {
  for (const interrupted of [true, false]) {
    const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 's-finalize-tools');
    let calls = 0;
    const model: ModelPort = { name: 'handoff-failure', generate: async (request) => {
      calls += 1;
      if (isFinalizeRequest(request)) throw new Error('handoff unavailable');
      return interrupted ? { text: '准备读取', toolCalls: [{ id: `read-${calls}`, name: 'read_file', arguments: {} }] } : { text: '完成。' };
    } };
    const { running } = rigOf(recorder, model);
    const result = await running as { finalText?: string; truncated: boolean };
    assert.equal(result.finalText, interrupted ? HarnessTexts.runtime('incompleteTurnHandoff') : '完成。');
    assert.equal(result.truncated, interrupted);
    assert.equal(calls, interrupted ? 3 : 1);
  }
});

test('预算耗尽无法请求模型时仍给出未完成交接，且不新增模型调用', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 's-budget-handoff');
  recorder.user('修复文件并验证结果。');
  let calls = 0;
  const stepRunner = new StepRunner({
    model: { name: 'must-not-send', generate: async () => { calls += 1; return { text: '不应发送此请求' }; } },
    tools: new SingleToolPort(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(), recorder, sessionId: 's-budget-handoff',
  });
  const runner = new TurnRunner({ stepRunner, recorder, policy: TurnPolicy.of({ maxSteps: 2, tokenBudget: 1, softTokenBudget: 0 }) });
  const result = await runner.run({ sessionId: 's-budget-handoff', workspaceRoot: process.cwd() });
  assert.equal(result.finalText, HarnessTexts.runtime('incompleteTurnHandoff'));
  const visible = SessionProjector.project(recorder.allEvents()).messages;
  assert.ok(visible.some((message) => message.kind === 'message' && message.role === 'assistant' && message.content === result.finalText), '网页投影必须包含与 API 返回值相同的交接');
  assert.equal(result.truncated, true);
  assert.equal(result.aborted, false);
  assert.equal(calls, 0);
});

test('预算拒绝后仅压缩一次历史，能放入剩余额度才调用模型', async () => {
  for (const irreducible of [false, true]) {
    const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 's-budget-context');
    recorder.user('修复用户指定的文件，保持公开接口。');
    if (!irreducible) for (let i = 0; i < 20; i += 1) {
      recorder.user(`检查阶段 ${i}`);
      recorder.assistant('已经检查的旧文件细节。'.repeat(100));
    }
    recorder.user('继续完成修复。');
    const requests: ModelRequest[] = [];
    const step = new StepRunner({
      model: { name: 'compact-before-send', generate: async (request) => { requests.push(request); return { text: '完成。' }; } },
      tools: new SingleToolPort(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
      repoMapContext: new RepoMapContextEngine(), recorder, sessionId: 's-budget-context',
      fragments: irreducible ? ['必须保留的系统约束。'.repeat(1000)] : [],
      compactor: new ContextCompactor({ maxTokens: 100_000, keepRecent: 2 }), maxOutputTokens: 128,
    });
    step.configureBudget(2000, 0);
    const run = step.run({ sessionId: 's-budget-context', workspaceRoot: process.cwd() });
    if (irreducible) {
      await assert.rejects(run, TokenBudgetExceededError);
      assert.equal(requests.length, 0);
    } else {
      assert.equal(await run, 'text');
      assert.equal(requests.length, 1, '被本地预算挡住的原请求不得发送');
      const request = requests[0]!;
      const estimator = new TokenEstimator();
      assert.ok(estimator.estimateMessages(request.messages) + estimator.estimate(JSON.stringify(request.tools)) + request.maxOutputTokens! <= 2000);
      // 2026-12-11 CR P1-3：预算触发的压缩是**一次性**的，不得把压缩游标写进事件日志
      // （否则下一回合 restoreCompactionState 会复用这次折叠，历史永久丢失）。
      const compacted = recorder.allEvents().some((event) =>
        JSON.stringify(event.payload).includes('ATTESTKERN_COMPACTION_V1'),
      );
      assert.equal(compacted, false, '预算触发的压缩不得持久化游标');
    }
  }
});

test('模型仍调工具 ⇒ 无工具回退一次并拿到文本（两段式）', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 's-finalize-tools');
  const model = new ScriptedModel();
  model.finalizeBehavior = 'tools';
  const { running } = rigOf(recorder, model);
  await running;

  const finalizeRequests = model.requests.filter((request) => request.finalize);
  assert.equal(finalizeRequests.length, 2, '违规调工具后必须回退重试一次');
  assert.equal(finalizeRequests[0]?.tools.length, 1, '第一段沿用主请求工具数组');
  assert.equal(finalizeRequests[1]?.tools.length, 0, '回退段必须是无工具请求（原兜底语义）');
  const assistant = log
    .all()
    .find((event) => event.type === 'assistant' && String((event.payload as { content?: string }).content ?? '').includes('兜底结论'));
  assert.ok(assistant !== undefined, '回退后必须拿到文本');
});

test('无主请求历史时兜底保持原形态（tools 为空数组）', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 's-finalize-tools');
  const model = new ScriptedModel();
  const stepRunner = new StepRunner({
    model,
    tools: new SingleToolPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId: 's-finalize-tools',
  });
  const text = await stepRunner.finalize();
  assert.equal(text, '兜底结论：任务已完成。', '无历史时兜底仍产出文本');
  assert.deepEqual(
    model.requests.map((request) => request.tools.length),
    [0],
    'lastRequestTools 缺省 ⇒ tools 为空数组（原形态）',
  );
});
