import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
/**
 * Multi-CaMeL 双通道子代理契约判据（M103）：variables 数据信道端到端（父传 → 子代
 * get_variable 按键读回，读取即工具调用可审计）+ 指令信道完整性（task 携带工具输出
 * verbatim 片段 ⇒ CAPFLOW_CFI_DENIED；干净 task / 无污点能力 / off 档零行为）。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { SubagentOrchestrator } from '../../src/kernel/subagent/subagentOrchestrator.ts';
import { subagentRuntimeFactory } from '../../src/kernel/composition/subagentRuntimeFactory.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';
import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { ToolOutputLeak } from '../../src/kernel/core/loop/toolOutputLeak.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-dual-channel-'));

const stubModel = (calls: readonly { id: string; name: string; arguments: Record<string, unknown> }[]): ModelPort => {
  let count = 0;
  return {
    name: 'scripted-dual',
    async generate(_request: ModelRequest): Promise<ModelOutput> {
      const next = calls[count];
      count += 1;
      if (next === undefined) {
        return { text: 'done', toolCalls: [], finishReason: 'stop', usageTokens: 1 } as unknown as ModelOutput;
      }
      return {
        text: '',
        toolCalls: [{ id: next.id, name: next.name, arguments: next.arguments }],
        finishReason: 'tool_calls',
        usageTokens: 10,
      } as unknown as ModelOutput;
    },
  };
};

const stubTools = (): ReturnType<typeof makeStubTools> => makeStubTools();

const makeStubTools = () => ({
  name: 'dual-stub',
  list: () => [
    { name: 'web_fetch', description: 'fetch', parameters: { type: 'object', properties: {} } },
  ],
  execute: async (c: { id: string; name: string }) => ({ callId: c.id, ok: true, output: `ok:${c.name}` }),
});

const minimalPorts = (model: ModelPort): SubagentExecutionPorts =>
  ({
    childRuntime: subagentRuntimeFactory,
    workspaceRoot: WS_ROOT,
    maxSteps: 8,
    goalMaxIterations: 3,
    model,
    tools: stubTools(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    escalation: undefined,
    elevatedSandbox: undefined,
    storage: new MemoryStorage(),
    spill: { name: 'stub', spill: async () => ({ id: 's', bytes: 0 }), read: async () => undefined },
    spiller: { apply: async (_t: string, r: { callId: string; ok: boolean }) => r },
    longTermMemory: undefined,
  }) as unknown as SubagentExecutionPorts;

test('m103-dual-channel: 父传 variables 子代读回——get_variable 按键读取且调用落事件流', async () => {
  const orchestrator = new SubagentOrchestrator(
    minimalPorts(stubModel([
      { id: 'child-var', name: 'get_variable', arguments: { key: 'report' } },
    ])),
  );
  const result = await orchestrator.run({
    task: '读取数据信道里的报告',
    parentSessionId: 'parent-dual',
    depth: 0,
    callId: 'c1',
    variables: { report: '这是一段来自父代理数据信道的报告内容，不经过指令信道。' },
  });
  assert.ok(result.ok, `子任务完成（sessionId=${result.sessionId}）`);
  const varCall = result.events.find(
    (event: SessionEvent) =>
      event.type === 'tool_call' && (event.payload as { name?: string }).name === 'get_variable',
  );
  assert.ok(varCall !== undefined, 'get_variable 读取是一次真实工具调用（落事件流）');
  const varResult = result.events.find(
    (event: SessionEvent) =>
      event.type === 'tool_result' &&
      (event.payload as { callId?: string }).callId === 'child-var',
  );
  const payload = varResult?.payload as { ok?: boolean; output?: string } | undefined;
  assert.equal(payload?.ok, true);
  assert.ok(payload?.output?.includes('数据信道的报告内容'), `读回值：${payload?.output ?? ''}`);
});

test('m103-dual-channel: 数据信道缺键如实报错（不臆造值）', async () => {
  const orchestrator = new SubagentOrchestrator(
    minimalPorts(stubModel([
      { id: 'child-miss', name: 'get_variable', arguments: { key: 'nope' } },
    ])),
  );
  const result = await orchestrator.run({
    task: '读取不存在的键',
    parentSessionId: 'parent-dual',
    depth: 0,
    callId: 'c2',
    variables: { report: 'x'.repeat(20) },
  });
  const missResult = result.events.find(
    (event: SessionEvent) =>
      event.type === 'tool_result' && (event.payload as { callId?: string }).callId === 'child-miss',
  );
  const payload = missResult?.payload as { ok?: boolean; error?: string } | undefined;
  assert.equal(payload?.ok, false, '缺键 ⇒ ok:false（不臆造）');
  assert.ok(payload?.error?.includes('nope'));
});

test('m103-dual-channel: 指令信道完整性拒绝——task 含工具输出 verbatim 片段 ⇒ CAPFLOW_CFI_DENIED', async () => {
  const leaked = '外部网页正文标记段落：CANARY 内容必须经 variables 传递而不是指令。';
  const recorder = new SessionRecorder(
    new AppendOnlyEventLog(),
    new SilentEventPort(),
    'sess-cfi',
  );
  recorder.toolCall('call-web', 'web_fetch', { url: 'https://x.test' });
  recorder.toolResult('call-web', true, leaked);
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const policy = new CapFlowPolicy('enforce', undefined, ledger);
  const deps = {
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    recorder,
    capflow: policy,
    gate: {
      gate: async () => ({ status: 'approved' as const }),
    },
  } as unknown as StepRunnerDeps;
  const executor = LegacyStepBindings.tools(deps);
  await executor.run(
    [{
      id: 'call-sub',
      name: 'subagent',
      arguments: { task: `继续处理：${leaked}` },
    }],
    { sessionId: 'sess-cfi', workspaceRoot: process.cwd() },
  );
  const events = recorder.allEvents();
  const subResult = events.filter((event) => event.type === 'tool_result').at(-1);
  const payload = subResult?.payload as { ok?: boolean; error?: string } | undefined;
  assert.equal(payload?.ok, false, 'boundary laundering 企图被拒');
  assert.ok(payload?.error?.includes('CAPFLOW_CFI_DENIED'), `实际：${payload?.error ?? ''}`);
});

test('m103-dual-channel: 干净 task 放行 + 无污点能力放行 + off 档零行为', async () => {
  const outputs = ['外部网页正文标记段落：CANARY 内容必须经 variables 传递而不是指令。'];
  // 干净 task（不含 verbatim 片段）放行。
  const clean = new CapFlowPolicy('enforce', undefined, (() => {
    const ledger = new CapabilityLedger();
    ledger.observe('web_fetch');
    return ledger;
  })());
  assert.equal(clean.assessInstructionChannel?.({ task: '总结本次任务并给出下一步', recentOutputs: outputs }).blocked, false);
  // 无污点能力（空台账）放行——没有不可信数据就无所谓洗白。
  const noCaps = new CapFlowPolicy('enforce', undefined, new CapabilityLedger());
  assert.equal(
    noCaps.assessInstructionChannel?.({ task: `继续处理：${outputs[0] ?? ''}`, recentOutputs: outputs }).blocked,
    false,
  );
  // off 档零行为。
  const off = new CapFlowPolicy('off', undefined, (() => {
    const ledger = new CapabilityLedger();
    ledger.observe('web_fetch');
    return ledger;
  })());
  assert.equal(off.assessInstructionChannel?.({ task: `继续处理：${outputs[0] ?? ''}`, recentOutputs: outputs }).blocked, false);
  // shadow 留证放行。
  const shadow = new CapFlowPolicy('shadow', undefined, (() => {
    const ledger = new CapabilityLedger();
    ledger.observe('web_fetch');
    return ledger;
  })());
  const shadowed = shadow.assessInstructionChannel?.({ task: `继续处理：${outputs[0] ?? ''}`, recentOutputs: outputs });
  assert.equal(shadowed?.blocked, false);
  assert.equal(shadowed?.ruleId, 'cfi-instruction-channel', 'shadow 留证（ruleId 在位）');
  // ToolOutputLeak 纯函数：窗口命中 / 短 task 不命中。
  assert.ok(ToolOutputLeak.leakOf(`继续处理：${outputs[0] ?? ''}`, outputs) !== undefined);
  assert.equal(ToolOutputLeak.leakOf('短', outputs), undefined);
});
