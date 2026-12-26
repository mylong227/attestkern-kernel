/**
 * 确定性工作量判据（不测墙钟）：`StepRunner` 的回合账本对**每次模型调用**只做一遍输入估算。
 *
 * 口径：同一份上下文分别以「配预算 / 不配预算」各跑一遍，数共享估算器的调用次数——
 * 上下文组装、容量分解等与预算无关的工作两遍相同，差值即账本的工作量。
 * 覆盖主请求（`run`）与兜底请求（`finalize`）：各恰一次 `estimateMessages`，
 * 文本估算恰为「请求消息各一次 + 工具 schema 一次」。回归形态：放行与入账各估一遍即翻倍。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ContextCompactor } from '../../src/kernel/context/compaction/contextCompactor.ts';
import { TokenEstimator, type TokenAccountableMessage } from '../../src/foundation/tokenEstimator.ts';
import { StepRunner } from '../../src/kernel/composition/stepRunner.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';

/** 数调用次数的估算器：只加计数，口径沿用父类。 */
class CountingEstimator extends TokenEstimator {
  public messageEstimates: number = 0;
  public textEstimates: number = 0;
  public override estimateMessages(messages: readonly TokenAccountableMessage[]): number {
    this.messageEstimates += 1;
    return super.estimateMessages(messages);
  }
  public override estimate(text: string): number {
    this.textEstimates += 1;
    return super.estimate(text);
  }
}

interface Counts {
  readonly messages: number;
  readonly texts: number;
}

/** 单工具目录：主请求与兜底请求的 tools 数组非空（工具 schema 的序列化估算才有的可数）。 */
const TOOL_PORT: ToolPort = {
  name: 'metering-tools',
  list: () => [{ name: 'read_file', description: '读取文件内容。', parameters: { type: 'object', properties: {} } }],
  execute: async (call) => ({ callId: call.id, ok: true }),
};

const sessionId = 'metering-work';

/** 以「配 / 不配预算」各跑一遍主请求 + 兜底请求，返回估算器调用计数与实际发出的请求。 */
const run = async (configured: boolean): Promise<{ afterStep: Counts; afterFinalize: Counts; requests: ModelRequest[] }> => {
  const counting = new CountingEstimator();
  const real = new ContextCompactor({ maxTokens: 100_000, keepRecent: 2 });
  // 共享估算器只能经压缩器注入（StepRunner 构造器读 `compactor.estimatorOf()`）；压缩本身仍由真实压缩器完成。
  const compactor = { compact: real.compact.bind(real), estimatorOf: () => counting } as unknown as StepRunnerDeps['compactor'];
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);
  recorder.user('修复 x.ts 并验证。');
  const requests: ModelRequest[] = [];
  const step = new StepRunner({
    model: { name: 'executor', generate: async (request) => {
      requests.push(request);
      return { text: '完成。', usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
    } },
    tools: TOOL_PORT, approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(), recorder, sessionId, compactor,
  });
  if (configured) step.configureBudget(1_000_000, 0);
  const snapshot = (): Counts => ({ messages: counting.messageEstimates, texts: counting.textEstimates });
  await step.run({ sessionId, workspaceRoot: process.cwd() });
  const afterStep = snapshot();
  await step.finalize();
  return { afterStep, afterFinalize: snapshot(), requests };
};

test('回合账本对每次模型调用只做一遍输入估算（主请求与兜底请求各 1 次 estimateMessages）', async () => {
  const budgeted = await run(true);
  const unbudgeted = await run(false);
  assert.equal(budgeted.requests.length, 2, '主请求 + 兜底请求');
  assert.equal(unbudgeted.requests.length, 2);
  /** 一次模型调用的账本工作量 = 配预算相对不配预算多出来的估算次数。 */
  const workOf = (budgetedBefore: Counts, budgetedAfter: Counts, plainBefore: Counts, plainAfter: Counts): Counts => ({
    messages: budgetedAfter.messages - budgetedBefore.messages - (plainAfter.messages - plainBefore.messages),
    texts: budgetedAfter.texts - budgetedBefore.texts - (plainAfter.texts - plainBefore.texts),
  });
  const none: Counts = { messages: 0, texts: 0 };
  const main = workOf(none, budgeted.afterStep, none, unbudgeted.afterStep);
  const handoff = workOf(budgeted.afterStep, budgeted.afterFinalize, unbudgeted.afterStep, unbudgeted.afterFinalize);
  for (const [label, work, request] of [['主请求', main, budgeted.requests[0]!], ['兜底请求', handoff, budgeted.requests[1]!]] as const) {
    assert.equal(work.messages, 1, `${label}：输入的消息估算应恰为 1 次`);
    assert.equal(work.texts, request.messages.length + 1, `${label}：文本估算应恰为「消息各一次 + 工具 schema 一次」`);
  }
});
