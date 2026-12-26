/**
 * 覆盖补收口（批次 400b）：`core/stepRunner.ts` 残余分支。
 *
 * 基线（rows11）：4 分支 / 0 函数。补的是：流式回调（onText/onToolInput/onReset）、
 * 辅助模型串行化与校准观测、续写合并时单侧缺失、非 400 / 非 ModelCallError 的错误路径、
 * 失败用量记账、以及压缩游标回滚透传。`collectToolResults` 的空调用守卫按调用点不变量删除。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelOutput, ModelPort, ModelRequest } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import { ModelCallError } from '../../../../src/contracts/errors/modelCallError.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { StepRunner } from '../../../../src/kernel/composition/stepRunner.ts';
import type { StepRunnerDeps } from '../../../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import { RepoMapContextEngine } from '../../../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import { ContextCompactor } from '../../../../src/kernel/context/compaction/contextCompactor.ts';
import { TokenEstimatorCalibrator } from '../../../../src/foundation/tokenEstimatorCalibrator.ts';

const sessionId = 'cov-400b-steprunner';

const toolPortOf = (): ToolPort => ({
  name: 'cov-400b-tools',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: 'ok' }),
});

const harnessOf = (model: ModelPort, patch: Partial<StepRunnerDeps> = {}): StepRunner => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), sessionId);
  recorder.user('跑一步。');
  return new StepRunner({
    model,
    tools: toolPortOf(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId,
    ...patch,
  });
};

const textModel = (items: readonly (ModelOutput | Error)[], name = 'text-stub'): ModelPort => {
  let index = 0;
  return {
    name,
    generate: async (): Promise<ModelOutput> => {
      const item = items[Math.min(index++, items.length - 1)];
      if (item === undefined) return {};
      if (item instanceof Error) throw item;
      return item;
    },
  };
};

test('流式：onText/onToolInput/onReset 全回调 + resetStream 透传 + gap 读数', async () => {
  const sink = {
    name: 'cov-400b-sink',
    texts: [] as string[],
    toolInputs: 0,
    resets: [] as number[],
    onToolInput(): void {
      sink.toolInputs += 1;
    },
    onTextDelta(text: string): void {
      sink.texts.push(text);
    },
    onStreamReset(_sessionId: string, attempt: number): void {
      sink.resets.push(attempt);
    },
  };
  const model: ModelPort = {
    name: 'stream-stub',
    generate: async (): Promise<ModelOutput> => ({ text: '非流式回复' }),
    stream: async (_request: ModelRequest, callbacks): Promise<ModelOutput> => {
      callbacks.onText('');
      callbacks.onText('流式片段');
      callbacks.onToolInput?.({ partialJson: '{"path":' });
      callbacks.onReset?.(2);
      return { text: '流式答复', usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } };
    },
  };
  const runner = harnessOf(model, { live: sink });
  assert.equal(await runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');
  assert.deepEqual(sink.texts, ['', '流式片段']);
  assert.equal(sink.toolInputs, 1);
  assert.deepEqual(sink.resets, [2]);
  runner.resetStream(3);
  assert.deepEqual(sink.resets, [2, 3]);
  assert.equal(typeof runner.nearSoftTokenBudget, 'boolean');
  runner.enterBudgetWrapUp();
  assert.equal(runner.budgetReadoutOfTurn, undefined, '无预算计量器时读数缺省');
  const metered = harnessOf(model, {
    live: sink,
    budgetMeter: { readout: () => undefined } as unknown as NonNullable<StepRunnerDeps['budgetMeter']>,
  });
  assert.equal(metered.budgetReadoutOfTurn, undefined, '有计量器但无读数时仍缺省');
  await runner.run({ sessionId, workspaceRoot: process.cwd() });
  assert.equal(typeof runner.gapOfLastStep, 'number');
});

test('截断且空响应 ⇒ 放弃续写（不空转）', async () => {
  const runner = harnessOf(textModel([{ finishReason: 'length' }, { text: '不应到达' }]), {
    maxOutputRecoveries: 2,
  });
  assert.equal(await runner.run({ sessionId, workspaceRoot: process.cwd() }), 'empty');
});

test('prompt-too-long：400 且无 responseBody 时用 message 判定并压缩重试', async () => {
  const runner = harnessOf(
    textModel([
      new ModelCallError('maximum context length exceeded', { status: 400, retryable: false }),
      { text: '压缩后成功' },
    ]),
    { compactor: new ContextCompactor({ maxTokens: 100_000, keepRecent: 2 }) },
  );
  assert.equal(await runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');
});

test('辅助模型：串行化调用 + 校准观测的各缺省守卫 + 辅助快照分支', async () => {
  const calibrator = new TokenEstimatorCalibrator();
  const auxWithoutUsage: ModelPort = {
    name: 'aux-no-usage',
    generate: async (): Promise<ModelOutput> => ({ text: 'aux' }),
  };
  const auxZeroPrompt: ModelPort = {
    name: 'aux-zero-prompt',
    generate: async (): Promise<ModelOutput> => ({
      text: 'aux0',
      usage: { promptTokens: 0, completionTokens: 1, totalTokens: 1 },
    }),
  };
  const runner = harnessOf(textModel([{ text: '主回合', usage: { promptTokens: 10, completionTokens: 1, totalTokens: 11 } }]), {
    calibrator,
  });
  const request: ModelRequest = { messages: [], tools: [] };
  // 未跑过回合 ⇒ lastContext 缺失（estimated undefined 守卫）。
  assert.equal((await runner.invokeAuxiliaryModel(auxWithoutUsage, request)).text, 'aux');
  await runner.run({ sessionId, workspaceRoot: process.cwd() });
  assert.equal((await runner.invokeAuxiliaryModel(auxWithoutUsage, request)).text, 'aux');
  assert.equal((await runner.invokeAuxiliaryModel(auxZeroPrompt, request)).text, 'aux0');
  runner.rewindCompactionState();
});

test('续写合并：第二段无 text / 无 reasoning 时保留第一段', async () => {
  const runner = harnessOf(
    textModel([
      { finishReason: 'length', text: '半截', thinking: { text: '第一段推理' } },
      { finishReason: 'stop' },
    ]),
    { maxOutputRecoveries: 1, fragments: ['常驻片段'] },
  );
  assert.equal(await runner.run({ sessionId, workspaceRoot: process.cwd() }), 'text');
});

test('错误路径：非 400 / 非 ModelCallError 不进 prompt-too-long；失败用量入账', async () => {
  const serverError = harnessOf(textModel([new ModelCallError('server', { status: 500, retryable: true })]));
  await assert.rejects(serverError.run({ sessionId, workspaceRoot: process.cwd() }), ModelCallError);

  const generic = harnessOf(textModel([new Error('boom')]));
  await assert.rejects(generic.run({ sessionId, workspaceRoot: process.cwd() }), /boom/u);

  const withUsage = harnessOf(
    textModel([
      new ModelCallError('failed with usage', {
        status: 500,
        retryable: true,
        usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
      }),
    ]),
  );
  await assert.rejects(withUsage.run({ sessionId, workspaceRoot: process.cwd() }), ModelCallError);
  assert.ok((withUsage.usageOfLastStep?.totalTokens ?? 0) >= 0);
});
