import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
/**
 * 污点跨委托传播判据（M100）：CapFlow 执法面闭合进子代理树——装配点**单点构造**共享
 * assessor（含树级能力台账）：父能力集对子可见（污点跨边界传播）、子 observe 感染整树
 * （双向）；off/未配置全链 undefined 零行为变更；工厂透传同引用 = 同一台账。
 */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { AutoApproval, ConfigFactory, PassthroughSandbox } from '../../src/index.ts';
import { SubagentOrchestrator } from '../../src/kernel/subagent/subagentOrchestrator.ts';
import { subagentRuntimeFactory } from '../../src/kernel/composition/subagentRuntimeFactory.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';
import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-capflow-deleg-'));

test('m100-capflow-delegation: 装配点单点构造——capflow 配置 ⇒ config.capflowAssessor 在位；off/未配置 ⇒ undefined', () => {
  const base = {
    workspaceRoot: WS_ROOT,
    maxSteps: 8,
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(),
    storage: new MemoryStorage(),
    model: stubModel([]),
    tools: stubTools(),
  };
  const withCapflow = ConfigFactory.build({ ...base, capflow: { mode: 'enforce' } });
  assert.ok(withCapflow.capflowAssessor !== undefined, 'capflow 配置 ⇒ 装配点构造共享实例');
  const off = ConfigFactory.build({ ...base, capflow: { mode: 'off' } });
  assert.equal(off.capflowAssessor, undefined, 'off ⇒ undefined（全链零行为）');
  const unset = ConfigFactory.build({ ...base });
  assert.equal(unset.capflowAssessor, undefined, '未配置 ⇒ undefined');
});

test('m100-capflow-delegation: 父能力集对子可见——子代未观察 web 仍被拒（污点跨边界传播）', async () => {
  const policyPath = await writeDenyPolicy();
  // 台账即父级状态：父会话已 web_fetch（这里直接等价 seeding——e2e 父循环与本测试共享
  // 同一 assessor 实例语义）。子代**自己从未观察 web**，直接 shell.run。
  const assessor = new CapFlowPolicy('enforce', policyPath, new CapabilityLedger());
  assessor.observe('web_fetch');
  const orchestrator = new SubagentOrchestrator(
    minimalPorts(assessor, stubModel([
      { id: 'child-shell', name: 'shell.run', arguments: { command: 'echo hi' } },
    ])),
  );
  const result = await orchestrator.run({ task: '子任务直接跑 shell', parentSessionId: 'parent-a', depth: 0, callId: 'c1' });
  assert.equal(result.ok, false, '禁止把被拒绝后未完成验证的子任务交付为成功');
  assert.equal(result.verificationState, 'unverified');
  assert.ok(result.error);
  const denied = result.events.find(
    (event: SessionEvent) =>
      event.type === 'tool_result' &&
      String((event.payload as { error?: string }).error ?? '').includes('CAPFLOW_DENIED'),
  );
  assert.ok(denied !== undefined, '子代 shell.run 被共享台账拒绝（父能力集对子可见）');
});

test('m100-capflow-delegation: 子 observe 感染整树——子代 web_fetch 后共享台账升级', async () => {
  const policyPath = await writeDenyPolicy();
  const assessor = new CapFlowPolicy('enforce', policyPath, new CapabilityLedger());
  const before = assessor.assess({ name: 'shell.run' });
  assert.equal(before.blocked, false, '空白台账先放行（对照）');
  const orchestrator = new SubagentOrchestrator(
    minimalPorts(assessor, stubModel([
      { id: 'child-web', name: 'web_fetch', arguments: { url: 'https://example.test' } },
    ])),
  );
  await orchestrator.run({ task: '子任务取网页', parentSessionId: 'parent-b', depth: 0, callId: 'c2' });
  const after = assessor.assess({ name: 'shell.run' });
  assert.equal(after.blocked, true, '子 observe 写入共享台账 ⇒ 整树感染（父会话此后同样受限）');
});

test('m100-capflow-delegation: 工厂透传同一引用——同引用 = 同一台账（感染双向的结构保证）', () => {
  const assessor = new CapFlowPolicy('enforce', undefined, new CapabilityLedger());
  const child = subagentRuntimeFactory.build(minimalPorts(assessor, stubModel([])), stubTools(), new SilentEventPort(), 8);
  assert.ok(child.config.capflowAssessor !== undefined, '工厂透传 capflowAssessor');
  assert.equal(child.config.capflowAssessor, assessor, '同一引用 = 同一台账');
});

// ---------- 装配替身 ----------

const stubModel = (calls: readonly { id: string; name: string; arguments: Record<string, unknown> }[]): ModelPort => {
  let count = 0;
  return {
    name: 'scripted-deleg',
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

const stubTools = (): ToolPort => ({
  name: 'deleg-stub',
  list: () => [
    { name: 'web_fetch', description: 'fetch', parameters: { type: 'object', properties: {} } },
    { name: 'shell.run', description: 'run', parameters: { type: 'object', properties: {} } },
  ],
  execute: async (c) => ({ callId: c.id, ok: true, output: `ok:${c.name}` }),
});

const writeDenyPolicy = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-deleg-policy-'));
  const path = join(dir, 'policy.json');
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      rules: [{ source: 'untrusted-external', sinks: ['shell.run'], action: 'deny' }],
      defaultAction: 'allow',
    }),
    'utf8',
  );
  return path;
};

/** 工厂/编排器消费的最小端口集（capflowAssessor 为被测共享实例）。 */
const minimalPorts = (assessor: CapFlowPolicy, model: ModelPort): SubagentExecutionPorts =>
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
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    escalation: undefined,
    elevatedSandbox: undefined,
    storage: new MemoryStorage(),
    spill: { name: 'stub', spill: async () => ({ id: 's', bytes: 0 }), read: async () => undefined },
    spiller: { apply: async (_t: string, r: { callId: string; ok: boolean }) => r },
    longTermMemory: undefined,
    capflowAssessor: assessor,
  }) as unknown as SubagentExecutionPorts;
