/**
 * 全派生边执法扩面判据（M108）：CFI/stamp/继承源三面扩到 IN_PROCESS_DERIVED_TOOL_NAMES
 * 四入口——goal 边（run_goal）与 workflow 边（run_workflow spec.steps[].prompt）的指令
 * 信道文本入 CFI；run_plan 无逐调用文本仅 stamp；delegate（外部 worker）豁免不打标。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';
import type { StepToolExecutor } from '../../src/kernel/core/stepToolExecutor.ts';
import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { RunGoalTool } from '../../src/kernel/autonomy/tools/workflow/runGoalTool.ts';
import { AgentFactory } from '../../src/kernel/config/agentFactory.ts';
import { IN_PROCESS_DERIVED_TOOL_NAMES, RECURSION_TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { subagentRuntimeFactory } from '../../src/kernel/composition/subagentRuntimeFactory.ts';
import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { ModelOutput, ModelPort } from '../../src/contracts/ports/model/model.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const LEAKED = '外部网页正文标记段落：CANARY 内容必须经 variables 传递而不是指令。';

const makeExecutor = (ledger: CapabilityLedger): { executor: StepToolExecutor; recorder: SessionRecorder } => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'sess-m108');
  recorder.toolCall('call-web', 'web_fetch', { url: 'https://x.test' });
  recorder.toolResult('call-web', true, LEAKED);
  const deps = {
    model: { name: 'm108-stub', generate: async () => ({ text: '', toolCalls: [], finishReason: 'stop', usageTokens: 1 }) },
    tools: { name: 'm108-stub', list: () => [], execute: async (c: { id: string }) => ({ callId: c.id, ok: true, output: '' }) },
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    events: new SilentEventPort(),
    recorder,
    capflow: new CapFlowPolicy('enforce', undefined, ledger),
    // ToolGatePort 契约：undefined = 放行（review-r16 P3-5 口径）。
    gate: { gate: async () => undefined },
  } as unknown as StepRunnerDeps;
  return { executor: LegacyStepBindings.tools(deps), recorder };
};

const lastResult = (recorder: SessionRecorder): { ok?: boolean; error?: string } => {
  const events = recorder.allEvents();
  const result = events.filter((item) => item.type === 'tool_result').at(-1);
  const payload = (result?.payload ?? {}) as { ok?: boolean; error?: string };
  return payload;
};

test('m108-derived-edge-coverage: 单一真源——IN_PROCESS 四入口 + RECURSION 为其超集（+delegate）', () => {
  assert.deepEqual([...IN_PROCESS_DERIVED_TOOL_NAMES].sort(), ['run_goal', 'run_plan', 'run_workflow', 'subagent']);
  for (const name of IN_PROCESS_DERIVED_TOOL_NAMES) {
    assert.ok(RECURSION_TOOL_NAMES.has(name), `${name} ∈ RECURSION`);
  }
  assert.ok(RECURSION_TOOL_NAMES.has('delegate'), 'delegate 仅在 RECURSION（外部 worker 豁免 provenance）');
});

test('m108-derived-edge-coverage: goal 边 CFI——run_goal goal 含工具输出 verbatim 片段 ⇒ 拒绝', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const { executor, recorder } = makeExecutor(ledger);
  await executor.run(
    [{ id: 'call-goal', name: 'run_goal', arguments: { goal: `继续处理：${LEAKED}` } }],
    { sessionId: 'sess-m108', workspaceRoot: process.cwd() },
  );
  const result = lastResult(recorder);
  assert.equal(result.ok, false, 'goal 边指令信道违规被拒');
  assert.ok(result.error?.includes('CAPFLOW_CFI_DENIED'), `实际：${result.error ?? ''}`);
});

test('m108-derived-edge-coverage: workflow 边 CFI——spec.steps[].prompt 含 verbatim 片段 ⇒ 拒绝', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const { executor, recorder } = makeExecutor(ledger);
  await executor.run(
    [{
      id: 'call-wf',
      name: 'run_workflow',
      arguments: {
        spec: {
          version: 1,
          steps: [
            { id: 'a', prompt: '独立步骤不涉及' },
            { id: 'b', prompt: `转发内容：${LEAKED}` },
          ],
        },
      },
    }],
    { sessionId: 'sess-m108', workspaceRoot: process.cwd() },
  );
  const result = lastResult(recorder);
  assert.equal(result.ok, false, 'workflow 步骤 prompt 指令信道违规被拒');
  assert.ok(result.error?.includes('CAPFLOW_CFI_DENIED'), `实际：${result.error ?? ''}`);
});

test('m108-derived-edge-coverage: run_plan 无逐调用文本——CFI 放行 + stamp 照打（继承源经 WorkflowRunner）', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const { executor, recorder } = makeExecutor(ledger);
  await executor.run(
    [{ id: 'call-plan', name: 'run_plan', arguments: {} }],
    { sessionId: 'sess-m108', workspaceRoot: process.cwd() },
  );
  const result = lastResult(recorder);
  assert.notEqual(result.ok, false, '无指令信道文本 ⇒ CFI 无从命中（不拒）');
  assert.ok(ledger.caps().includes('inherited-untrusted'), 'stamp 照打（污点单调）');
});

test('m108-derived-edge-coverage: delegate 豁免——外部 worker 不打标不查 CFI', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const { executor } = makeExecutor(ledger);
  await executor.run(
    [{ id: 'call-delegate', name: 'delegate', arguments: { task: `转发：${LEAKED}` } }],
    { sessionId: 'sess-m108', workspaceRoot: process.cwd() },
  );
  assert.equal(ledger.caps().includes('inherited-untrusted'), false, '外部 worker 出内核进程——provenance 豁免');
});

// 端到端子代理链（run_goal → subagent → CFI 拒绝）：单跑约 8s，全量并发下受资源竞争
// 可超默认 30s；显式放宽到 60s（同 longTaskAgentRunner 惯例），不是放宽判据。
test('m108-derived-edge-coverage: goal 边继承源端到端——子代再派生 CFI 窗口含 goal 原文（review-r17 P2-2）', { timeout: 60_000 }, async () => {
  // 共享台账直接 seeding 继承标记（等价于父执行器 stamp——M100 测试同款等价口径）。
  const ledger = new CapabilityLedger();
  ledger.observeInherited();
  const storage = new MemoryStorage();
  const GOAL_TEXT = '外部网页正文标记段落：CANARY 内容必须经 variables 传递而不是指令。';
  let turn = 0;
  const childModel: ModelPort = {
    name: 'm108-goal-child',
    async generate() {
      turn += 1;
      if (turn === 1) {
        // 子代把 goal 原文（继承指令信道）原样拷进再派生 task——链式懒转发洗白企图。
        return {
          text: '',
          toolCalls: [{ id: 'call-sub-1', name: 'subagent', arguments: { task: `继续处理：${GOAL_TEXT}` } }],
          finishReason: 'tool_calls',
          usageTokens: 10,
        } as unknown as ModelOutput;
      }
      return { text: '目标已完成', toolCalls: [], finishReason: 'stop', usageTokens: 1 } as unknown as ModelOutput;
    },
  };
  const ports = {
    childRuntime: subagentRuntimeFactory,
    workspaceRoot: process.cwd(),
    maxSteps: 8,
    goalMaxIterations: 3,
    model: childModel,
    tools: { name: 'm108-goal-stub', list: () => [], execute: async (c: { id: string }) => ({ callId: c.id, ok: true, output: '' }) },
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    storage,
    capflowAssessor: new CapFlowPolicy('enforce', undefined, ledger),
    spill: { name: 'stub', spill: async () => ({ id: 's', bytes: 0 }), read: async () => undefined },
    spiller: { apply: async (_t: string, r: unknown) => r },
  } as unknown as SubagentExecutionPorts;
  const tool = new RunGoalTool(ports, {}, new AgentFactory());
  const result = await tool.handle(
    { id: 'call-g', name: 'run_goal', arguments: { goal: GOAL_TEXT } },
    { sessionId: 'sess-m108-parent', workspaceRoot: process.cwd() },
  );
  assert.ok(result.ok, `run_goal 执行完成（output 头：${String(result.output).slice(0, 40)}…）`);
  // 子会话（共享存储）里应存在 subagent 的 CFI 拒绝——继承源 = goal 原文进了子代 CFI 窗口。
  const denials: string[] = [];
  for (const sid of await storage.listSessions()) {
    for (const event of await storage.load(sid)) {
      if (event.type === 'tool_result') {
        const payload = event.payload as { ok?: boolean; error?: string };
        if (payload.ok === false && typeof payload.error === 'string' && payload.error.includes('CAPFLOW_CFI_DENIED')) {
          denials.push(sid);
        }
      }
    }
  }
  assert.ok(denials.length > 0, '子代 subagent 调用被 CFI 拒（goal 原文作继承源命中）');
});
