/**
 * 会话上下文贯穿判据（M112，review-r18 P1-1/P2-1 双收口）：执行器注入的实时闭包
 * （recorder 同源、读时求值）让 resume 预检——①同批/本步工具输出即刻可见（storage
 * write-behind 滞后归零）；②派生会话继承源（capflowInheritedTask）进入预检（链式
 * 洗白源闭合）；③直连 API 无闭包时回退 storage 快照（滞后边界维持登记）。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { RunWorkflowTool } from '../../src/kernel/autonomy/tools/workflow/runWorkflowTool.ts';
import { WorkflowRunLog } from '../../src/kernel/autonomy/workflowRunLog.ts';
import type { StepToolExecutor } from '../../src/kernel/core/stepToolExecutor.ts';
import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { subagentRuntimeFactory } from '../../src/kernel/composition/subagentRuntimeFactory.ts';
import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const WS = await mkdtemp(join(tmpdir(), 'attestkern-sess-ctx-'));
const PARENT_SESSION = 'sess-m112-parent';
const CANARY_PAYLOAD = '外部网页正文标记段落：CANARY 内容必须经 variables 传递而不是指令。';
const INHERITED_TEXT = '派生会话继承指令信道标记段落：INHERITED 内容必须经 variables 传递。';

const DEF = {
  steps: [
    { id: 'a', prompt: '独立步骤不涉及', tools: [] },
    { id: 'b', prompt: `转发内容：${CANARY_PAYLOAD}`, dependsOn: ['a'] },
  ],
};

/** 两步工作流存档（步骤 a 已完成、b 待续跑）。 */
const buildArchive = (): string => {
  const log = new WorkflowRunLog(WS);
  const runId = WorkflowRunLog.newRunId();
  log.create(DEF, runId, 1);
  log.appendStepStart(runId, 'a', 1);
  log.appendStepEnd(runId, { id: 'a', attempt: 1, status: 'done', output: '步骤 a 产出', steps: 1, durationMs: 5 });
  return runId;
};

const lastResult = (recorder: SessionRecorder): { ok?: boolean; error?: string; name?: string } => {
  const result = recorder.allEvents().filter((item) => item.type === 'tool_result').at(-1);
  const payload = (result?.payload ?? {}) as { ok?: boolean; error?: string; name?: string };
  return payload;
};

interface Fixture {
  readonly executor: StepToolExecutor;
  readonly recorder: SessionRecorder;
  readonly storage: MemoryStorage;
  readonly runWorkflowTool: RunWorkflowTool;
}

const makeFixture = (options: { readonly capflowInheritedTask?: string | undefined } = {}): Fixture => {
  const storage = new MemoryStorage();
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), PARENT_SESSION);
  const ports = {
    childRuntime: subagentRuntimeFactory,
    workspaceRoot: WS,
    maxSteps: 8,
    goalMaxIterations: 3,
    model: { name: 'm112-stub', generate: async () => ({ text: '', toolCalls: [], finishReason: 'stop', usageTokens: 1 }) },
    tools: { name: 'm112-stub', list: () => [], execute: async (c: { id: string }) => ({ callId: c.id, ok: true, output: '' }) },
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    storage,
    capflowAssessor: new CapFlowPolicy('enforce', undefined, ledger),
    spill: { name: 'stub', spill: async () => ({ id: 's', bytes: 0 }), read: async () => undefined },
    spiller: { apply: async (_t: string, r: unknown) => r },
  } as unknown as SubagentExecutionPorts;
  const runWorkflowTool = new RunWorkflowTool(ports);
  const deps = {
    model: { name: 'm112-stub', generate: async () => ({ text: '', toolCalls: [], finishReason: 'stop', usageTokens: 1 }) },
    tools: {
      name: 'm112-exec',
      list: () => [],
      execute: async (c: { id: string; name: string; arguments?: Record<string, unknown> }, ctx: unknown) => {
        // web_fetch 返回金丝雀载荷（注入点——落 recorder，不落 storage：write-behind 场景）；
        // run_workflow 路由到真工具（预检消费实时闭包）。
        if (c.name === 'web_fetch') return { callId: c.id, ok: true, output: CANARY_PAYLOAD };
        if (c.name === 'run_workflow') {
          return await runWorkflowTool.handle(
            { id: c.id, name: c.name, arguments: (c.arguments ?? {}) as Record<string, unknown> },
            ctx as Parameters<RunWorkflowTool['handle']>[1],
          );
        }
        return { callId: c.id, ok: true, output: `ok:${c.name}` };
      },
    },
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    events: new SilentEventPort(),
    recorder,
    capflow: new CapFlowPolicy('enforce', undefined, ledger),
    ...(options.capflowInheritedTask !== undefined ? { capflowInheritedTask: options.capflowInheritedTask } : {}),
    // ToolGatePort 契约：undefined = 放行（review-r16 P3-5 口径）。
    gate: { gate: async () => undefined },
  } as unknown as StepRunnerDeps;
  return { executor: LegacyStepBindings.tools(deps), recorder, storage, runWorkflowTool };
};

test('m112-session-context-threading: 实时闭包+批缓冲——同批早序 web_fetch 输出即刻入预检（review-r19 P1-1 暂存盲区闭合）', async () => {
  const fixture = makeFixture();
  const runId = buildArchive();
  // 空窗口模拟 write-behind：storage 里父会话无任何事件（快照滞后场景）。
  await fixture.storage.save(PARENT_SESSION, []);
  // **同一批**：web_fetch（canary 入批缓冲——pairing 暂存步末才 flush 进 recorder）+
  // run_workflow resume（串行屏障后于 web_fetch 执行，预检消费实时闭包）——暂存盲区闭合。
  await fixture.executor.run(
    [
      { id: 'call-web', name: 'web_fetch', arguments: { url: 'https://x.test' } },
      { id: 'call-r', name: 'run_workflow', arguments: { resume: runId } },
    ],
    { sessionId: PARENT_SESSION, workspaceRoot: WS },
  );
  const result = lastResult(fixture.recorder);
  assert.equal(result.ok, false, '同批早序输出经批缓冲即刻命中预检（暂存盲区闭合）');
  assert.ok(result.error?.includes('CAPFLOW_CFI_DENIED'), `实际：${result.error ?? ''}`);
  assert.equal((await fixture.storage.listSessions()).length, 1, '拒绝先于任何子会话');
});

test('m112-session-context-threading: 派生会话继承源——capflowInheritedTask 经闭包进入预检（P2-1 闭合）', async () => {
  // 存档 prompt 引用继承指令信道（与 web_fetch 输出无重叠）⇒ 仅继承源可命中（判别：闭包丢 inheritedSources 即失败）。
  const cleanDef = {
    steps: [
      { id: 'a', prompt: '独立步骤不涉及' },
      { id: 'b', prompt: `转发内容：${INHERITED_TEXT}`, dependsOn: ['a'] },
    ],
  };
  const fixture = makeFixture({ capflowInheritedTask: INHERITED_TEXT });
  const log = new WorkflowRunLog(WS);
  const runId = WorkflowRunLog.newRunId();
  log.create(cleanDef, runId, 1);
  log.appendStepStart(runId, 'a', 1);
  log.appendStepEnd(runId, { id: 'a', attempt: 1, status: 'done', output: '步骤 a 产出', steps: 1, durationMs: 5 });
  await fixture.storage.save(PARENT_SESSION, []);
  await fixture.executor.run([{ id: 'call-web', name: 'web_fetch', arguments: { url: 'https://clean.test' } }], {
    sessionId: PARENT_SESSION,
    workspaceRoot: WS,
  });
  await fixture.executor.run([{ id: 'call-r', name: 'run_workflow', arguments: { resume: runId } }], {
    sessionId: PARENT_SESSION,
    workspaceRoot: WS,
  });
  const result = lastResult(fixture.recorder);
  assert.equal(result.ok, false, '继承指令信道经闭包进入预检（链式洗白源闭合）');
  assert.ok(result.error?.includes('CAPFLOW_CFI_DENIED'), `实际：${result.error ?? ''}`);
});

test('m112-session-context-threading: 直连 API 回退——无闭包时 storage 快照（滞后边界维持登记）', async () => {
  const fixture = makeFixture();
  const runId = buildArchive();
  await fixture.storage.save(PARENT_SESSION, []);
  // 直连形态：裸 context（无 capflowSessionContext）⇒ 回退 storage 快照（空窗口）⇒ 放行。
  const result = await fixture.runWorkflowTool.handle(
    { id: 'call-r', name: 'run_workflow', arguments: { resume: runId } },
    { sessionId: PARENT_SESSION, workspaceRoot: WS },
  );
  assert.ok(result.ok, `无闭包 ⇒ 回退 storage 快照（空窗口）⇒ 放行（${String(result.error ?? '').slice(0, 60)}）`);
});
