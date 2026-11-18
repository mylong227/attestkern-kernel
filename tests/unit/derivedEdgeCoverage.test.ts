/**
 * 全派生边执法扩面判据（M108）：CFI/stamp/继承源三面扩到 IN_PROCESS_DERIVED_TOOL_NAMES
 * 四入口——goal 边（run_goal）与 workflow 边（run_workflow spec.steps[].prompt）的指令
 * 信道文本入 CFI；run_plan 无逐调用文本仅 stamp；delegate（外部 worker）豁免不打标。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';
import { StepToolExecutor } from '../../src/kernel/core/stepToolExecutor.ts';
import { SessionRecorder } from '../../src/kernel/core/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { IN_PROCESS_DERIVED_TOOL_NAMES, RECURSION_TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes.ts';

process.env.OMNI_REPO_MAP = '0';

const LEAKED = '外部网页正文标记段落：CANARY 内容必须经 variables 传递而不是指令。';

const makeExecutor = (ledger: CapabilityLedger): StepToolExecutor => {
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
  return new StepToolExecutor(deps);
};

const lastResult = (executor: StepToolExecutor): { ok?: boolean; error?: string } => {
  const recorder: SessionRecorder = (executor as unknown as { deps: { recorder: SessionRecorder } }).deps.recorder;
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
  const executor = makeExecutor(ledger);
  await executor.run(
    [{ id: 'call-goal', name: 'run_goal', arguments: { goal: `继续处理：${LEAKED}` } }],
    { sessionId: 'sess-m108', workspaceRoot: process.cwd() },
  );
  const result = lastResult(executor);
  assert.equal(result.ok, false, 'goal 边指令信道违规被拒');
  assert.ok(result.error?.includes('CAPFLOW_CFI_DENIED'), `实际：${result.error ?? ''}`);
});

test('m108-derived-edge-coverage: workflow 边 CFI——spec.steps[].prompt 含 verbatim 片段 ⇒ 拒绝', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const executor = makeExecutor(ledger);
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
  const result = lastResult(executor);
  assert.equal(result.ok, false, 'workflow 步骤 prompt 指令信道违规被拒');
  assert.ok(result.error?.includes('CAPFLOW_CFI_DENIED'), `实际：${result.error ?? ''}`);
});

test('m108-derived-edge-coverage: run_plan 无逐调用文本——CFI 放行 + stamp 照打（继承源经 WorkflowRunner）', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const executor = makeExecutor(ledger);
  await executor.run(
    [{ id: 'call-plan', name: 'run_plan', arguments: {} }],
    { sessionId: 'sess-m108', workspaceRoot: process.cwd() },
  );
  const result = lastResult(executor);
  assert.notEqual(result.ok, false, '无指令信道文本 ⇒ CFI 无从命中（不拒）');
  assert.ok(ledger.caps().includes('inherited-untrusted'), 'stamp 照打（污点单调）');
});

test('m108-derived-edge-coverage: delegate 豁免——外部 worker 不打标不查 CFI', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const executor = makeExecutor(ledger);
  await executor.run(
    [{ id: 'call-delegate', name: 'delegate', arguments: { task: `转发：${LEAKED}` } }],
    { sessionId: 'sess-m108', workspaceRoot: process.cwd() },
  );
  assert.equal(ledger.caps().includes('inherited-untrusted'), false, '外部 worker 出内核进程——provenance 豁免');
});
