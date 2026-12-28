/**
 * 取消的**边界**判据（2026-11-11 审计 P2 闭环）。
 *
 * 旧实现只在「竞速」层取消：`tools.execute()` 已被调用后才看 signal，且并行批里一个调用被
 * 取消后其余 worker 仍继续取活。后果有两类：
 *  - 等待审批/取锁期间按 Stop，工具仍会真正启动（内存写入、外部调用）；
 *  - 随后暂存事件被清掉 ⇒ 副作用发生却**没有审计痕迹**。
 *
 * 本文件钉住四条边界：护栏、调度器、执行器、兜底摘要——取消必须在**动手之前**生效，
 * 且必须作为结构化 `CancelledError` 向上穿透（不得被当成普通失败或正常收尾）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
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
import { ToolExecutionGuard } from '../../src/kernel/core/loop/toolExecutionGuard.ts';
import { ToolScheduler } from '../../src/kernel/core/loop/toolScheduler.ts';
import { CancelledError } from '../../src/foundation/cancelledError.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import type { ModelOutput, ModelPort } from '../../src/contracts/ports/model/model.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';

/** 记账工具端口：记录被真正启动的调用。 */
class RecordingTools implements ToolPort {
  public readonly name = 'recording';
  public readonly started: string[] = [];
  /** 第一个调用执行时触发的回调（模拟「执行期间用户按 Stop」）。 */
  public onFirstCall: (() => void) | undefined;

  /** @returns 空工具定义。 */
  public list(): readonly never[] {
    return [];
  }

  /**
   * @param call 工具调用。
   * @returns 成功结果。
   */
  public async execute(call: ToolCall): Promise<ToolResult> {
    this.started.push(call.id);
    if (this.started.length === 1) this.onFirstCall?.();
    return { callId: call.id, ok: true, output: 'ok' };
  }
}

/** 静默记录器（本文件只看取消行为，不看事件）。 */
const recorderOf = (sessionId: string): SessionRecorder =>
  new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);

test('ToolExecutionGuard：signal 已取消时根本不启动工具（副作用不得发生）', async () => {
  const tools = new RecordingTools();
  const guard = new ToolExecutionGuard(tools);
  const controller = new AbortController();
  controller.abort('user');
  await assert.rejects(
    guard.execute(
      { id: 'c1', name: 'read_file', arguments: {} },
      { sessionId: 's-guard', workspaceRoot: process.cwd(), signal: controller.signal },
    ),
    (error: unknown) => CancelledError.is(error),
  );
  assert.deepEqual(tools.started, [], '取消在排队时不得再调 tools.execute');
});

test('ToolExecutionGuard：工具响应取消并立即拒绝时仍向上层传递会话取消原因', async () => {
  const controller = new AbortController();
  const guard = new ToolExecutionGuard({
    name: 'cancel-aware',
    list: () => [],
    execute: (_call, { signal }) => new Promise<never>((_resolve, reject) => {
      assert.ok(signal);
      signal.addEventListener('abort', () => reject(new Error('工具已停止')), { once: true });
    }),
  });
  const outcome = guard.execute(
    { id: 'cancel-aware', name: 'shell', arguments: {} },
    { sessionId: 's', workspaceRoot: process.cwd(), signal: controller.signal },
  );
  controller.abort('parent');
  await assert.rejects(outcome, (error: unknown) => error instanceof CancelledError && error.reason === 'parent');
});

test('ToolScheduler：批内取消后不再派发排队调用（在飞调用自行收尾）', async () => {
  const controller = new AbortController();
  const started: string[] = [];
  const scheduler = new ToolScheduler({ maxParallel: 2 });
  const calls: ToolCall[] = Array.from({ length: 6 }, (_unused, index) => ({
    id: `call-${String(index)}`,
    name: 'read_file',
    arguments: {},
  }));
  const execute = async (call: ToolCall): Promise<ToolResult> => {
    started.push(call.id);
    if (started.length === 1) controller.abort('user');
    return { callId: call.id, ok: true, output: 'ok' };
  };
  await assert.rejects(
    scheduler.run(calls, execute, controller.signal),
    (error: unknown) => CancelledError.is(error),
    '取消必须穿透调度器（不是记成工具失败）',
  );
  assert.ok(
    started.length < calls.length,
    `取消后不得继续派发：已启动 ${String(started.length)} / 共 ${String(calls.length)}`,
  );
});

test('StepToolExecutor：批次开始前已取消 ⇒ 零工具启动、零事件', async () => {
  const recorder = recorderOf('s-exec-cancel');
  const tools = new RecordingTools();
  const controller = new AbortController();
  controller.abort('user');
  const deps = {
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    recorder,
    tools,
    signal: controller.signal,
  } as unknown as StepRunnerDeps;
  const executor = LegacyStepBindings.tools(deps);
  await assert.rejects(
    executor.run([{ id: 'call-1', name: 'read_file', arguments: {} }], {
      sessionId: 's-exec-cancel',
      workspaceRoot: process.cwd(),
    }),
    (error: unknown) => CancelledError.is(error),
  );
  assert.deepEqual(tools.started, [], '取消批不得启动任何工具');
  assert.deepEqual(
    recorder.allEvents().filter((event) => event.type === 'tool_call' || event.type === 'tool_result'),
    [],
    '未启动的调用不得留下任何工具事件',
  );
});

test('StepRunner.finalize：兜底摘要阶段的取消必须上抛（不得当成正常截断收尾）', async () => {
  const sessionId = 's-finalize-cancel';
  const controller = new AbortController();
  const recorder = recorderOf(sessionId);
  let finalizeStarted = false;
  // M88 起兜底摘要请求沿用主请求的 tools（保前缀缓存），不能再按 tools.length 判别请求
  // 形态；改按「末条消息是兜底交接指令」判别。
  const handoff = HarnessTexts.runtime('finalizeHandoffPrompt');
  const isFinalize = (request: { readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }> }): boolean => {
    const last = request.messages[request.messages.length - 1];
    return last?.role === 'user' && last.content === handoff;
  };
  const model: ModelPort = {
    name: 'finalize-hang',
    generate: async (request): Promise<ModelOutput> => {
      // 主步请求：空响应，跑满 maxSteps 后进入兜底摘要。
      if (!isFinalize(request)) return {};
      finalizeStarted = true;
      const signal = request.signal;
      if (signal === undefined) throw new Error('兜底摘要必须带取消信号');
      if (signal.aborted) throw new CancelledError(CancelledError.reasonOf(signal));
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(new CancelledError(CancelledError.reasonOf(signal))),
          { once: true },
        );
      });
      return { text: '迟到的摘要' };
    },
  };
  const stepRunner = new StepRunner({
    model,
    tools: new RecordingTools(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId,
    signal: controller.signal,
  });
  const turn = new TurnRunner({ stepRunner, recorder, policy: TurnPolicy.of({ maxSteps: 2 }) });
  const running = turn.run({ sessionId, workspaceRoot: process.cwd(), signal: controller.signal });
  for (let index = 0; index < 300 && !finalizeStarted; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(finalizeStarted, '回合应进入兜底摘要（否则测不到收尾阶段取消）');
  controller.abort('user');
  await assert.rejects(
    running,
    (error: unknown) => CancelledError.is(error),
    '取消不得被 finalize 的 catch 吞掉（否则调用方会把 Stop 当成正常完成）',
  );
});
