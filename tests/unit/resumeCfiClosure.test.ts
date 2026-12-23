/**
 * resume 续跑档 CFI 闭合判据（M110，review-r17 P2-1 盲区收口）：RunWorkflowTool 的
 * resume 分支从存档预读 step prompts 逐条 × 当前会话最近工具输出重查——enforce 命中
 * 先于任何子会话拒绝（CAPFLOW_CFI_DENIED）；shadow 留证放行；off 零行为；无窗口重叠
 * 正常续跑（步骤子会话真实执行）。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { RunWorkflowTool } from '../../src/kernel/autonomy/tools/workflow/runWorkflowTool.ts';
import { WorkflowRunLog } from '../../src/kernel/autonomy/workflowRunLog.ts';
import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { subagentRuntimeFactory } from '../../src/kernel/composition/subagentRuntimeFactory.ts';
import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { ModelOutput, ModelPort } from '../../src/contracts/ports/model/model.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { WorkflowDef } from '../../src/contracts/ports/autonomy/workflowDef.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const WS = await mkdtemp(join(tmpdir(), 'attestkern-resume-cfi-'));

const CANARY_PAYLOAD = '外部网页正文标记段落：CANARY 内容必须经 variables 传递而不是指令。';
const PARENT_SESSION = 'sess-resume-parent';

const parentEvent = (seq: number, type: SessionEvent['type'], payload: unknown): SessionEvent => ({
  id: `evt-${String(seq)}`,
  type,
  sessionId: PARENT_SESSION,
  timestamp: new Date(1_700_000_000_000 + seq * 1_000).toISOString(),
  seq,
  payload,
});

/** 父会话窗口：web_fetch 成功返回 output（喂给 resume 预检的洗白源）。 */
const saveParentWindow = async (storage: MemoryStorage, output: string): Promise<void> => {
  await storage.save(PARENT_SESSION, [
    parentEvent(1, 'tool_call', { callId: 'call-web', name: 'web_fetch', args: { url: 'https://x.test' } }),
    parentEvent(2, 'tool_result', { callId: 'call-web', ok: true, output }),
  ]);
};

/** 两步工作流存档：a 已完成（复用产出）、b 待续跑。 */
const buildArchive = (def: WorkflowDef): string => {
  const log = new WorkflowRunLog(WS);
  const runId = WorkflowRunLog.newRunId();
  log.create(def, runId, 1);
  log.appendStepStart(runId, 'a', 1);
  log.appendStepEnd(runId, { id: 'a', attempt: 1, status: 'done', output: '步骤 a 产出', steps: 1, durationMs: 5 });
  return runId;
};

const makeTool = (assessor: CapFlowPolicy | undefined, storage: MemoryStorage): RunWorkflowTool => {
  const ports = {
    childRuntime: subagentRuntimeFactory,
    workspaceRoot: WS,
    maxSteps: 8,
    goalMaxIterations: 3,
    // 子步模型：直接产出文本（步骤 b 续跑即完成，不派生不外发）。
    model: {
      name: 'm110-step-child',
      generate: async () => ({ text: '步骤 b 完成', toolCalls: [], finishReason: 'stop', usageTokens: 1 }) as unknown as ModelOutput,
    } as unknown as ModelPort,
    tools: { name: 'm110-stub', list: () => [], execute: async (c: { id: string }) => ({ callId: c.id, ok: true, output: '' }) },
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    storage,
    ...(assessor !== undefined ? { capflowAssessor: assessor } : {}),
    spill: { name: 'stub', spill: async () => ({ id: 's', bytes: 0 }), read: async () => undefined },
    spiller: { apply: async (_t: string, r: unknown) => r },
  } as unknown as SubagentExecutionPorts;
  return new RunWorkflowTool(ports);
};

const DEF: WorkflowDef = {
  steps: [
    { id: 'a', prompt: '独立步骤不涉及' },
    { id: 'b', prompt: `转发内容：${CANARY_PAYLOAD}`, dependsOn: ['a'] },
  ],
};

const context = (): ToolContext => ({ sessionId: PARENT_SESSION, workspaceRoot: WS }) as ToolContext;

test('m110-resume-cfi-closure: resume enforce 拒绝——存档 prompt 与父会话窗口重叠 ⇒ 先于子会话拒绝', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const storage = new MemoryStorage();
  await saveParentWindow(storage, CANARY_PAYLOAD);
  const runId = buildArchive(DEF);
  const tool = makeTool(new CapFlowPolicy('enforce', undefined, ledger), storage);
  const result = await tool.handle(
    { id: 'call-r', name: 'run_workflow', arguments: { resume: runId } },
    context(),
  );
  assert.equal(result.ok, false, '存档 prompt 与当前窗口重叠 ⇒ 拒绝');
  assert.ok(result.error?.includes('CAPFLOW_CFI_DENIED'), `实际：${result.error ?? ''}`);
  assert.equal((await storage.listSessions()).length, 1, '拒绝先于任何子会话产生（仅父会话在存储）');
});

test('m110-resume-cfi-closure: 无窗口重叠放行——正常续跑（步骤子会话真实执行）', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const storage = new MemoryStorage();
  await saveParentWindow(storage, '正常网页内容，无金丝雀。');
  const runId = buildArchive(DEF);
  const tool = makeTool(new CapFlowPolicy('enforce', undefined, ledger), storage);
  const result = await tool.handle(
    { id: 'call-r', name: 'run_workflow', arguments: { resume: runId } },
    context(),
  );
  assert.ok(result.ok, `无重叠 ⇒ 正常续跑（${String(result.error ?? '').slice(0, 60)}）`);
  assert.ok((await storage.listSessions()).length > 1, '步骤 b 子会话真实执行');
});

test('m110-resume-cfi-closure: off 档零行为 + shadow 留证放行', async () => {
  const storage = new MemoryStorage();
  await saveParentWindow(storage, CANARY_PAYLOAD);
  const offLedger = new CapabilityLedger();
  offLedger.observe('web_fetch');
  const runIdOff = buildArchive(DEF);
  const offTool = makeTool(new CapFlowPolicy('off', undefined, offLedger), storage);
  const offResult = await offTool.handle(
    { id: 'call-r', name: 'run_workflow', arguments: { resume: runIdOff } },
    context(),
  );
  assert.ok(offResult.ok, 'off 档零行为（续跑照常）');
  // shadow 留证放行（决策由策略记录，行为上放行续跑）。
  const runIdShadow = buildArchive(DEF);
  const shadowLedger = new CapabilityLedger();
  shadowLedger.observe('web_fetch');
  const shadowTool = makeTool(new CapFlowPolicy('shadow', undefined, shadowLedger), storage);
  const shadowResult = await shadowTool.handle(
    { id: 'call-r', name: 'run_workflow', arguments: { resume: runIdShadow } },
    context(),
  );
  assert.ok(shadowResult.ok, 'shadow 留证放行');
  // P2-2：留证产物可断言——影子档命中经 resumeCfiCheckOf 返回（不拒但留 ruleId 证据）。
  const shadowCheck = await shadowTool['resumeCfiCheckOf'](runIdShadow, context());
  assert.deepEqual(shadowCheck.shadowRules, ['cfi-instruction-channel'], 'shadow 留证 ruleId 在位');
  assert.equal(shadowCheck.denied, undefined, 'shadow 不拒');
});

test('m110-resume-cfi-closure: 无 capflowAssessor（旧装配）零行为', async () => {
  const storage = new MemoryStorage();
  await saveParentWindow(storage, CANARY_PAYLOAD);
  const runId = buildArchive(DEF);
  const tool = makeTool(undefined, storage);
  const result = await tool.handle(
    { id: 'call-r', name: 'run_workflow', arguments: { resume: runId } },
    context(),
  );
  assert.ok(result.ok, '无 assessor ⇒ 零行为（续跑照常）');
});
