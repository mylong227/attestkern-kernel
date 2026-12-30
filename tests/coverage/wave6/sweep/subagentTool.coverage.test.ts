/**
 * wave6 清扫 · 子智能体工具（`adapters/tool/workflow/subagentTool.ts`）。
 *
 * 覆盖目标：实参校验（缺 task / variables 形状 / tools 白名单）、编排器失败面、
 * 派生用量回灌，以及 `render` 的全部分支（截断、熔断、未验证、写禁用、改动不可取回、
 * patch 截断、>20 文件省略、patch 未落盘）。
 *
 * 全部通过注入桩：不启动子进程、不触网。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SubagentTool } from '../../../../src/kernel/autonomy/tools/workflow/subagentTool.ts';
import type { SubagentOrchestrator } from '../../../../src/kernel/subagent/subagentOrchestrator.ts';
import type { SubagentRequest } from '../../../../src/kernel/subagent/subagentTypes.ts';
import type { SubagentResult } from '../../../../src/contracts/ports/subagent/subagentResult.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

/** 记录请求并回放预置结果的编排器桩。 */
class FakeOrchestrator {
  public readonly requests: SubagentRequest[] = [];

  public result: SubagentResult;

  public constructor(result: SubagentResult) {
    this.result = result;
  }

  public async run(request: SubagentRequest): Promise<SubagentResult> {
    this.requests.push(request);
    return this.result;
  }
}

/** 最小工具调用。 */
const callOf = (args: Record<string, unknown>): ToolCall => ({
  id: 'call-sub-1',
  name: 'subagent',
  arguments: args,
});

/** 最小工具上下文。 */
const contextOf = (extra: Partial<ToolContext> = {}): ToolContext => ({
  sessionId: 'sess-parent',
  workspaceRoot: process.cwd(),
  ...extra,
});

/** 成功结果基线。 */
const resultOf = (extra: Partial<SubagentResult> = {}): SubagentResult => ({
  ok: true,
  sessionId: 'sess-child',
  output: '子任务结论',
  steps: 3,
  durationMs: 120,
  depth: 2,
  events: [],
  ...extra,
});

/** 构造工具 + 桩。 */
const harness = (result: SubagentResult): { tool: SubagentTool; orchestrator: FakeOrchestrator } => {
  const orchestrator = new FakeOrchestrator(result);
  const tool = new SubagentTool(orchestrator as unknown as SubagentOrchestrator);
  return { tool, orchestrator };
};

test('SubagentTool：缺 task / 空白 task 拒绝且不调用编排器', async () => {
  const { tool, orchestrator } = harness(resultOf());
  const missing = await tool.handle(callOf({}), contextOf());
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? '', /缺少子任务描述/u);
  const blank = await tool.handle(callOf({ task: '   ' }), contextOf());
  assert.equal(blank.ok, false);
  assert.equal(orchestrator.requests.length, 0);
});

test('SubagentTool：variables 只在普通对象时下传（数组/字符串/null 一律丢弃）', async () => {
  const { tool, orchestrator } = harness(resultOf());
  const variables = { artifact: { id: 7 } };
  await tool.handle(callOf({ task: 't', variables }), contextOf());
  assert.deepEqual(orchestrator.requests[0]?.variables, variables);

  await tool.handle(callOf({ task: 't', variables: [1, 2] }), contextOf());
  assert.equal(orchestrator.requests[1]?.variables, undefined);
  await tool.handle(callOf({ task: 't', variables: 'x' }), contextOf());
  assert.equal(orchestrator.requests[2]?.variables, undefined);
  await tool.handle(callOf({ task: 't', variables: null }), contextOf());
  assert.equal(orchestrator.requests[3]?.variables, undefined);
  assert.equal('variables' in (orchestrator.requests[3] ?? {}), false, '缺省时不注入字段');
});

test('SubagentTool：tools 白名单过滤非字符串，全非法/非数组视为继承', async () => {
  const { tool, orchestrator } = harness(resultOf());
  await tool.handle(callOf({ task: 't', tools: ['read_file', 3, 'grep'] }), contextOf());
  assert.deepEqual(orchestrator.requests[0]?.tools, ['read_file', 'grep']);

  await tool.handle(callOf({ task: 't', tools: [1, 2] }), contextOf());
  assert.equal(orchestrator.requests[1]?.tools, undefined);
  await tool.handle(callOf({ task: 't', tools: 'read_file' }), contextOf());
  assert.equal(orchestrator.requests[2]?.tools, undefined);
});

test('SubagentTool：delegationUsage 与父取消信号原样下传', async () => {
  const usage = { remaining: 2 };
  const controller = new AbortController();
  const { tool, orchestrator } = harness(resultOf());
  await tool.handle(
    callOf({ task: 't' }),
    contextOf({
      delegationUsage: usage as unknown as ToolContext['delegationUsage'],
      signal: controller.signal,
    }),
  );
  assert.equal(orchestrator.requests[0]?.delegationUsage, usage);
  assert.equal(orchestrator.requests[0]?.signal, controller.signal);
});

test('SubagentTool：编排器失败 —— 有 error 用 error，无 error 用兜底文案', async () => {
  const first = harness(resultOf({ ok: false, error: '深度超限' }));
  const failed = await first.tool.handle(callOf({ task: 't' }), contextOf());
  assert.deepEqual(failed, { callId: 'call-sub-1', ok: false, error: '深度超限' });

  const second = harness(resultOf({ ok: false, error: undefined } as never));
  const fallback = await second.tool.handle(callOf({ task: 't' }), contextOf());
  assert.match(fallback.error ?? '', /子智能体执行失败/u);
});

test('SubagentTool：usageTokens 存在时回灌父账本，缺省不调用', async () => {
  const seen: number[] = [];
  const withUsage = harness(resultOf({ usageTokens: 42 }));
  const ok = await withUsage.tool.handle(
    callOf({ task: 't' }),
    contextOf({ onDerivedUsage: (tokens) => seen.push(tokens) }),
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(seen, [42]);

  const without = harness(resultOf());
  await without.tool.handle(callOf({ task: 't' }), contextOf({ onDerivedUsage: (tokens) => seen.push(tokens) }));
  assert.deepEqual(seen, [42], '未上报用量不得凭空计量');
});

test('SubagentTool.render：截断 / 熔断 / 未验证三种警示各自出现', async () => {
  const truncated = harness(resultOf({ truncated: true, verificationState: 'unverified' }));
  const truncatedOut = await truncated.tool.handle(callOf({ task: 't' }), contextOf());
  assert.match(truncatedOut.output ?? '', /达步数上限/u);
  assert.match(truncatedOut.output ?? '', /以\*\*未验证\*\*状态收尾/u);

  const aborted = harness(resultOf({ aborted: true }));
  const abortedOut = await aborted.tool.handle(callOf({ task: 't' }), contextOf());
  assert.match(abortedOut.output ?? '', /被失控熔断\/取消/u);
});

test('SubagentTool.renderWrites：写禁用 / 改动不可取回 两种提示优先于文件清单', async () => {
  const forbidden = harness(
    resultOf({ writesForbidden: true, changedFiles: ['a.ts'], patchPath: 'p.patch' }),
  );
  const forbiddenOut = await forbidden.tool.handle(callOf({ task: 't' }), contextOf());
  assert.match(forbiddenOut.output ?? '', /写类工具已被禁用/u);
  assert.doesNotMatch(forbiddenOut.output ?? '', /隔离工作树/u);

  const unrecoverable = harness(resultOf({ writesUnrecoverable: true, changedFiles: ['a.ts'] }));
  const unrecoverableOut = await unrecoverable.tool.handle(callOf({ task: 't' }), contextOf());
  assert.match(unrecoverableOut.output ?? '', /改动不可取回/u);
});

test('SubagentTool：按交接和释放结果提示，不引导绕过父级审批', async () => {
  const handoff: NonNullable<SubagentResult['handoff']> = {
    schemaVersion: 1, taskId: 'sess-child', parentSessionId: 'sess-parent', workspace: { id: 'w', kind: 'worktree' },
    tools: [], isolation: [], budget: { owner: 'sess-parent', maxSteps: 3, observedAt: new Date().toISOString() },
    policy: { source: 'local' }, changes: { state: 'complete', paths: ['a.ts'], patchPath: 'p.patch' },
    outcome: 'completed', release: 'released', persisted: true,
  };
  const message = async (extra: Partial<SubagentResult>) => {
    const { tool } = harness(resultOf({ changedFiles: ['a.ts'], patchPath: 'p.patch', handoff, ...extra }));
    const result = await tool.handle(callOf({ task: 't' }), contextOf());
    assert.doesNotMatch(result.output ?? '', /git apply/u);
    return result.output ?? '';
  };
  assert.match(await message({}), /宿主单独审批/u);
  assert.match(await message({ patchTruncated: true }), /补丁不完整/u);
  assert.match(await message({ handoff: { ...handoff, readOnlyReason: 'unbound' } }), /仅允许只读/u);
  assert.match(await message({ handoff: { ...handoff, release: 'failed' } }), /禁止自动合并/u);
  assert.match(await message({ handoff: { ...handoff, persisted: false } }), /禁止自动合并/u);
});

test('SubagentTool.renderWrites：空改动不提示；<=20 文件列全；>20 文件省略并标注截断', async () => {
  const none = harness(resultOf({ changedFiles: [] }));
  const noneOut = await none.tool.handle(callOf({ task: 't' }), contextOf());
  assert.doesNotMatch(noneOut.output ?? '', /主工作区尚未改动/u);

  const few = harness(
    resultOf({ changedFiles: ['a.ts', 'b.ts'], patchPath: '.attestkern/patches/1.patch', patchTruncated: true }),
  );
  const fewOut = await few.tool.handle(callOf({ task: 't' }), contextOf());
  assert.match(fewOut.output ?? '', /改动了 2 个文件/u);
  assert.match(fewOut.output ?? '', /patch 已截断，清单完整/u);
  assert.match(fewOut.output ?? '', /\.attestkern\/patches\/1\.patch/u);
  assert.match(fewOut.output ?? '', /改动文件：a\.ts、b\.ts/u);

  const manyFiles = Array.from({ length: 21 }, (_, index) => `f${String(index)}.ts`);
  const many = harness(resultOf({ changedFiles: manyFiles }));
  const manyOut = await many.tool.handle(callOf({ task: 't' }), contextOf());
  assert.match(manyOut.output ?? '', /…（共 21 个）/u);
  assert.doesNotMatch(manyOut.output ?? '', /f20\.ts/u, '第 21 个只出现在计数里');
  assert.match(manyOut.output ?? '', /\(未落盘\)/u, '缺 patchPath 时显式标注');
});
