/**
 * CapFlow 确认门判据（M99）：`require-approval` 规则从「枚举预留按 deny」落地为
 * **真确认门**——enforce 档命中 ⇒ 走 `ApprovalPort`（allow 放行且审批随 callId/args
 * 入审计；deny 或无审批人 fail-closed 拒绝，CAPFLOW_APPROVAL_DENIED）；shadow 留证
 * 放行不改行为；裁决与执行按 callId + 请求摘要绑定（防 TOCTOU）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, PassthroughSandbox, Runtime } from '../../src/index.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';
import type { EnforcementMode } from '../../src/contracts/ports/security/enforcementMode.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ApprovalDecision } from '../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { StoragePort } from '../../src/contracts/ports/memory/storage/storagePort.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-capflow-confirm-'));

/** 写一份 require-approval 策略文件（injected-untrusted/web 都不触发；untrusted-external → shell.run 需确认）。 */
const writeConfirmPolicy = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-capflow-policy-'));
  const path = join(dir, 'policy.json');
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      rules: [
        { source: 'untrusted-external', sinks: ['shell.run'], action: 'require-approval' },
      ],
      defaultAction: 'allow',
    }),
    'utf8',
  );
  return path;
};

/** 脚本化模型：先 web_fetch（授 untrusted-external 能力），再 shell.run（命中确认规则）。 */
class ScriptedModel implements ModelPort {
  public readonly name = 'scripted';
  private count = 0;

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    this.count += 1;
    if (this.count === 1) {
      return {
        text: '',
        toolCalls: [{ id: 'call-web', name: 'web_fetch', arguments: { url: 'https://example.test' } }],
        finishReason: 'tool_calls',
        usageTokens: 10,
      } as unknown as ModelOutput;
    }
    if (this.count === 2) {
      return {
        text: '',
        toolCalls: [{ id: 'call-shell', name: 'shell.run', arguments: { command: 'echo hi' } }],
        finishReason: 'tool_calls',
        usageTokens: 10,
      } as unknown as ModelOutput;
    }
    return { text: 'done', toolCalls: [], finishReason: 'stop', usageTokens: 1 } as unknown as ModelOutput;
  }
}

const tools: ToolPort = {
  name: 'capflow-confirm-stub',
  list: () => [
    { name: 'web_fetch', description: 'fetch', parameters: { type: 'object', properties: {} } },
    { name: 'shell.run', description: 'run', parameters: { type: 'object', properties: {} } },
  ],
  execute: async (c) => ({ callId: c.id, ok: true, output: `ok:${c.name}` }),
};

/** 记录审批请求的替身端口：web_fetch 恒放行（让污点能力先授予），shell.run 按脚本裁决。 */
class RecordingApproval implements ApprovalPort {
  public readonly name = 'recording';
  public readonly requests: ApprovalRequest[] = [];

  public constructor(private readonly shellVerdict: ApprovalDecision) {}

  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.push(request);
    if (request.toolName === 'web_fetch') return 'allow';
    return this.shellVerdict;
  }
}

/** 审批端口故障替身：shell.run 的 decide 直接抛错（确认门 fail-closed 路径）。 */
class ThrowingApproval implements ApprovalPort {
  public readonly name = 'throwing';

  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (request.toolName === 'shell.run') {
      throw new Error('approval backend down');
    }
    return 'allow';
  }
}

const buildAgent = async (model: ModelPort, storage: StoragePort, approvals: ApprovalPort, policyPath: string, mode: EnforcementMode): Promise<Agent> => {
  const config = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps: 8,
    model,
    storage,
    tools,
    approvals,
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(),
    capflow: { mode, policyPath },
  });
  return new Agent(await Runtime.createRuntime(config));
};

const lastResultOf = async (agent: Agent, sessionId: string): Promise<{ ok?: boolean; error?: string } | undefined> => {
  const events = await agent.eventsOf(sessionId);
  const last = events.filter((event) => event.type === 'tool_result').at(-1);
  if (last === undefined) return undefined;
  return last.payload as { ok?: boolean; error?: string };
};

test('m99-capflow-confirm-gate: 策略级三态——enforce 命中 require-approval ⇒ requireApproval:true；shadow 不置位；off 恒无规则', async () => {
  const policyPath = await writeConfirmPolicy();
  const enforce = new CapFlowPolicy('enforce', policyPath, new CapabilityLedger());
  enforce.observe('web_fetch');
  const confirm = enforce.assess({ name: 'shell.run' });
  assert.equal(confirm.blocked, false, '确认门不是拒绝');
  assert.equal(confirm.requireApproval, true);
  assert.ok(confirm.ruleId !== undefined);
  const shadow = new CapFlowPolicy('shadow', policyPath, new CapabilityLedger());
  shadow.observe('web_fetch');
  const shadowed = shadow.assess({ name: 'shell.run' });
  assert.equal(shadowed.requireApproval, undefined, 'shadow = 只观察，不触发确认');
  assert.equal(shadowed.blocked, false);
  const off = new CapFlowPolicy('off', policyPath, new CapabilityLedger());
  off.observe('web_fetch');
  assert.equal(off.assess({ name: 'shell.run' }).requireApproval, undefined);
});

test('m99-capflow-confirm-gate: allow 放行且审批入审计——审批请求带 callId 与 args', async () => {
  const policyPath = await writeConfirmPolicy();
  const approvals = new RecordingApproval('allow');
  const agent = await buildAgent(new ScriptedModel(), new MemoryStorage(), approvals, policyPath, 'enforce');
  const sessionId = 'confirm-allow';
  await agent.runTask('跑确认门', undefined, undefined, sessionId);
  const result = await lastResultOf(agent, sessionId);
  assert.equal(result?.ok, true, '审批 allow ⇒ 调用执行');
  // 审批请求绑定 callId 与 args（TOCTOU 防御面：裁决与执行按同一 callId 关联）。
  // review-r14 P2-1/P2-5 双请求语义钉板：confirm（source=capflow-confirm，真实 target）
  // + 门禁审批（无 source）各一次——确认与审批叠加是既定语义（防御纵深）。
  const shellRequests = approvals.requests.filter((request) => request.toolName === 'shell.run');
  assert.equal(shellRequests.length, 2, 'confirm + 门禁审批各一次');
  const confirmRequest = shellRequests[0];
  assert.equal(confirmRequest?.source, 'capflow-confirm', '确认请求带来源标注（缓存旁路依据）');
  assert.equal(confirmRequest?.callId, 'call-shell');
  assert.equal(confirmRequest?.target, 'echo hi', '真实命令 target（RuleApproval 命令条件规则可命中）');
  assert.deepEqual(confirmRequest?.args, { command: 'echo hi' });
  assert.equal(shellRequests[1]?.source, undefined, '第二次 = 门禁审批（无来源标注）');
});

test('m99-capflow-confirm-gate: deny 拒绝——staged 失败 CAPFLOW_APPROVAL_DENIED，不执行', async () => {
  const policyPath = await writeConfirmPolicy();
  const approvals = new RecordingApproval('deny');
  const agent = await buildAgent(new ScriptedModel(), new MemoryStorage(), approvals, policyPath, 'enforce');
  const sessionId = 'confirm-deny';
  await agent.runTask('跑确认门', undefined, undefined, sessionId);
  const result = await lastResultOf(agent, sessionId);
  assert.equal(result?.ok, false);
  assert.ok(result?.error?.includes('CAPFLOW_APPROVAL_DENIED'), `实际：${result?.error ?? ''}`);
});

test('m99-capflow-confirm-gate: 审批端口异常 fail-closed——decide 抛错 ⇒ CAPFLOW_APPROVAL_DENIED', async () => {
  const policyPath = await writeConfirmPolicy();
  const agent = await buildAgent(new ScriptedModel(), new MemoryStorage(), new ThrowingApproval(), policyPath, 'enforce');
  const sessionId = 'confirm-port-failure';
  await agent.runTask('跑确认门', undefined, undefined, sessionId);
  const result = await lastResultOf(agent, sessionId);
  assert.equal(result?.ok, false);
  assert.ok(result?.error?.includes('CAPFLOW_APPROVAL_DENIED'), `实际：${result?.error ?? ''}`);
});

test('m99-capflow-confirm-gate: AutoApproval 缺省装配下确认门自动放行（既有审批策略层复用）', async () => {
  const policyPath = await writeConfirmPolicy();
  const approvals = new AutoApproval();
  const agent = await buildAgent(new ScriptedModel(), new MemoryStorage(), approvals, policyPath, 'enforce');
  const sessionId = 'confirm-auto';
  await agent.runTask('跑确认门', undefined, undefined, sessionId);
  const result = await lastResultOf(agent, sessionId);
  assert.equal(result?.ok, true);
});
