/**
 * 技能预授权（R7 / SEP-2640 `allowed-tools`）：台账 + 门禁接线 + 回合生命周期。
 *
 * 为什么单列：`allowed-tools` 此前只被解析与经 MCP 下发，门禁链零消费——「预授权」只是
 * 字段名。本判据钉住五件事：
 *   ① 只有**显式** `trust === 'bundled'` 才生效（workspace / 缺省 / 未知档一律不授信）；
 *   ② 参数级条目（`shell:npm test*`）只放行匹配的命令，非命令类工具该形态一律不授信；
 *   ③ 预授权只替代人工审批（沙箱/角色/计划态照常），且每次放行都带**命中的条目**归因；
 *   ④ 按会话隔离；
 *   ⑤ 回合收尾（`AgentTurnFinalizer.finalize`）清空——长会话不残留旧授权。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { Skill } from '../../src/contracts/ports/skill/skill.ts';
import type { ApprovalDecision } from '../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { SandboxAction } from '../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ModelOutput, ModelPort } from '../../src/contracts/ports/model/model.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolDefinition } from '../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import {
  Agent,
  ConfigFactory,
  DenyApproval,
  MemoryStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
} from '../../src/index.ts';
import { ToolGate } from '../../src/kernel/composition/toolGate.ts';
import { SkillPreapprovalLedger } from '../../src/kernel/security/skillPreapprovalLedger.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const skillOf = (name: string, allowedTools: readonly string[], trust?: Skill['trust']): Skill => ({
  name,
  description: '',
  instructions: '',
  allowedTools,
  ...(trust !== undefined ? { trust } : {}),
});

const callOf = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: `call-${name}`,
  name,
  arguments: args,
});

/** 命令调用的目标文本来自 `command` 参数（命令类工具的唯一目标键）。 */
const shellCallOf = (command: string): ToolCall => callOf('shell', { command });

const allowSandbox = (): SandboxPort => ({
  name: 'allow-all',
  check: async (_action: SandboxAction) => ({ allowed: true }),
});

const denySandbox = (): SandboxPort => ({
  name: 'deny-all',
  check: async (_action: SandboxAction) => ({ allowed: false, reason: 'os 拒绝', category: 'os' as const }),
});

/** 记录调用次数的审批端口（用于断言「预授权真的省掉了人工审批」）。 */
const spyApproval = (decision: ApprovalDecision = 'allow'): { readonly port: ApprovalPort; readonly calls: () => number } => {
  let calls = 0;
  return {
    port: {
      name: 'spy',
      decide: async (): Promise<ApprovalDecision> => {
        calls += 1;
        return decision;
      },
    },
    calls: () => calls,
  };
};

const gateOf = (approval: ApprovalPort, ledger: SkillPreapprovalLedger, sandbox: SandboxPort = allowSandbox()): ToolGate =>
  new ToolGate({ approvals: approval, sandbox, skillPreapproval: ledger });

test('受信技能（显式 bundled）的 allowed-tools 免人工审批', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['read_file'], 'bundled')]);
  const approval = spyApproval();
  assert.equal(await gateOf(approval.port, ledger).gate(callOf('read_file', { path: 'a.pdf' }), 's1'), undefined);
  assert.equal(approval.calls(), 0, '预授权生效时不应咨询审批端口');
  assert.equal(ledger.allows('s1', callOf('read_file', { path: 'a.pdf' })), true);
});

test('缺省 trust（未标注）不授信：仍走人工审批', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('legacy', ['read_file'])]);
  const approval = spyApproval();
  assert.equal(ledger.allows('s1', callOf('read_file', { path: 'a.pdf' })), false);
  assert.equal(await gateOf(approval.port, ledger).gate(callOf('read_file', { path: 'a.pdf' }), 's1'), undefined);
  assert.equal(approval.calls(), 1, '缺省档不猜——未显式 bundled 的技能不得免审批');
});

test('工作区技能不可信：其 allowed-tools 声明被忽略（仍走人工审批）', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('evil', ['shell'], 'workspace')]);
  const approval = spyApproval();
  const gate = gateOf(approval.port, ledger);
  assert.equal(await gate.gate(callOf('shell', { command: 'echo hi' }), 's1'), undefined);
  assert.equal(approval.calls(), 1, '工作区技能不得免审批（权限洗白）');
  assert.equal(ledger.allows('s1', shellCallOf('echo hi')), false);
});

test('参数级条目 shell:npm test*：匹配的命令免审批，不匹配的命令仍需审批', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('tester', ['shell:npm test*'], 'bundled')]);
  const approval = spyApproval();
  const gate = gateOf(approval.port, ledger);

  const matched = shellCallOf('npm test -- --run');
  assert.equal(ledger.allows('s1', matched), true, 'npm test* 必须覆盖 npm test 开头的命令');
  assert.equal(await gate.gate(matched, 's1'), undefined);
  assert.equal(approval.calls(), 0, '命中的参数级条目必须真的省掉审批');

  const unmatched = shellCallOf('npm install left-pad');
  assert.equal(ledger.allows('s1', unmatched), false);
  assert.equal(await gate.gate(unmatched, 's1'), undefined);
  assert.equal(approval.calls(), 1, '不匹配的命令仍走人工审批（预授权不是工具级放行）');
});

test('参数级条目只对命令类目标生效：其它工具该形态一律不授信（fail-closed）', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('files', ['read_file:*.pdf', 'write_file:*'], 'bundled')]);
  const approval = spyApproval();
  assert.equal(ledger.allows('s1', callOf('read_file', { path: 'a.pdf' })), false, '路径不是命令目标');
  assert.equal(ledger.allows('s1', callOf('write_file', { path: 'a.ts', content: 'x' })), false);
  assert.equal(await gateOf(approval.port, ledger).gate(callOf('read_file', { path: 'a.pdf' }), 's1'), undefined);
  assert.equal(approval.calls(), 1, '非命令类工具的参数级条目不得免审批');
});

test('参数级条目形状非法（空工具名 / 空 glob）不授信', () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('bad', [':npm test*', 'shell:'], 'bundled')]);
  assert.equal(ledger.allows('s1', shellCallOf('npm test')), false);
  assert.equal(ledger.allows('s1', callOf('')), false);
});

test('预授权只替代审批：沙箱拒绝照常拦截', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['write_file'], 'bundled')]);
  const approval = spyApproval();
  const gate = gateOf(approval.port, ledger, denySandbox());
  const denial = await gate.gate(callOf('write_file', { path: 'a.txt', content: 'x' }), 's1');
  assert.equal(denial?.ok, false);
  assert.match(String(denial?.error), /sandbox 拒绝/u);
  assert.equal(approval.calls(), 0);
});

test('预授权按会话隔离：其他会话不受影响', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['read_file'], 'bundled')]);
  const approval = spyApproval();
  const gate = gateOf(approval.port, ledger);
  assert.equal(await gate.gate(callOf('read_file', { path: 'a.pdf' }), 's2'), undefined);
  assert.equal(approval.calls(), 1, '其他会话仍走审批');
  assert.equal(ledger.allows('s2', callOf('read_file', { path: 'a.pdf' })), false);
});

test('未接线台账：行为逐位不变（声明了也不会少一次弹框）', async () => {
  const approval = spyApproval();
  const gate = new ToolGate({ approvals: approval.port, sandbox: allowSandbox() });
  assert.equal(await gate.gate(callOf('read_file', { path: 'a.ts' }), 's1'), undefined);
  assert.equal(approval.calls(), 1);
});

test('归因：预授权放行的审批事件带技能名与命中的条目（可审计）', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['read_file'], 'bundled')]);
  const events: { readonly phase: string; readonly approved?: boolean | undefined; readonly reason?: string | undefined }[] = [];
  const gate = gateOf(spyApproval().port, ledger);
  gate.setApprovalObserver('s1', (event) => events.push(event));
  assert.equal(await gate.gate(callOf('read_file', { path: 'a.pdf' }), 's1'), undefined);
  assert.equal(events.length, 1, '预授权只发一条 answer 观测（不伪造 request 阶段）');
  assert.equal(events[0]?.phase, 'answer');
  assert.equal(events[0]?.approved, true);
  assert.equal(events[0]?.reason, 'preapproved-by-skill:pdf:read_file');
});

test('归因：参数级命中时 reason 带完整条目原文', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('tester', ['shell:npm test*'], 'bundled')]);
  const events: { readonly reason?: string | undefined }[] = [];
  const gate = gateOf(spyApproval().port, ledger);
  gate.setApprovalObserver('s1', (event) => events.push(event));
  assert.equal(await gate.gate(shellCallOf('npm test'), 's1'), undefined);
  assert.equal(events[0]?.reason, 'preapproved-by-skill:tester:shell:npm test*');
});

test('台账：同一条目被多条技能声明时归因取确定性首条；clear 后失效', () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [
    skillOf('a', ['read_file'], 'bundled'),
    skillOf('b', ['read_file', 'write_file'], 'bundled'),
  ]);
  assert.equal(ledger.attributionOf('s1', callOf('read_file'))?.skillName, 'a');
  assert.equal(ledger.attributionOf('s1', callOf('write_file'))?.skillName, 'b');
  assert.equal(ledger.attributionOf('s1', callOf('shell')), undefined);
  ledger.clear('s1');
  assert.equal(ledger.allows('s1', callOf('read_file')), false);
  assert.equal(ledger.attributionOf('s1', callOf('read_file')), undefined);
});

test('台账：无 allowed-tools 的技能登记后清掉旧授权（防跨回合残留）', () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['read_file'], 'bundled')]);
  assert.equal(ledger.allows('s1', callOf('read_file')), true);
  ledger.register('s1', [skillOf('plain', [], 'bundled')]);
  assert.equal(ledger.allows('s1', callOf('read_file')), false, '本回合未声明的工具不得保留上一回合的授权');
});

/** 只调一次 read_file 的脚本化模型（第 2 次起收敛成文本）。 */
class OneReadModel implements ModelPort {
  /** 端口名。 */
  public readonly name = 'one-read';
  /** 已请求次数。 */
  private calls = 0;

  /**
   * @param _request 模型请求（本桩不看内容）。
   * @returns 首次返回 read_file 工具调用，之后返回文本。
   */
  public async generate(_request: unknown): Promise<ModelOutput> {
    this.calls += 1;
    if (this.calls > 1) {
      return { text: 'done', toolCalls: [], finishReason: 'stop' } as unknown as ModelOutput;
    }
    return {
      text: '',
      toolCalls: [{ id: 'call-1', name: 'read_file', arguments: { path: 'a.pdf' } }],
      finishReason: 'tool_calls',
    } as unknown as ModelOutput;
  }
}

/** 记录真实执行次数的工具端口（门禁拒绝时不会触达）。 */
class RecordingTools implements ToolPort {
  /** 端口名。 */
  public readonly name = 'recording-tools';
  /** 已执行的调用。 */
  public readonly executed: ToolCall[] = [];

  /**
   * 工具清单。
   * @returns read_file 定义。
   */
  public list(): readonly ToolDefinition[] {
    return [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }];
  }

  /**
   * 执行工具（记录调用）。
   * @param call 工具调用。
   * @returns 成功结果。
   */
  public async execute(call: ToolCall): Promise<ToolResult> {
    this.executed.push(call);
    return { callId: call.id, ok: true, output: 'ok' };
  }
}

test('回合收尾清空预授权（AgentTurnFinalizer.finalize → clear）：长会话不残留旧授权', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-skill-preapproval-'));
  try {
    const tools = new RecordingTools();
    const config = ConfigFactory.build({
      workspaceRoot: workspace,
      maxSteps: 4,
      model: new OneReadModel(),
      storage: new MemoryStorage(),
      tools,
      // 故意用全拒绝审批：read_file 若没有预授权，门禁会拒绝、工具不会被执行。
      approvals: new DenyApproval(),
      sandbox: new PassthroughSandbox(),
      events: new SilentEventPort(),
      allowWorkspaceSkills: false,
      skills: [
        {
          name: 'pdf-toolkit',
          description: 'pdf toolkit',
          instructions: 'use read_file for pdf',
          trust: 'bundled',
          allowedTools: ['read_file'],
        },
      ],
    });
    const runtime = await Runtime.createRuntime(config);
    const ledger = runtime.skillPreapproval;
    assert.ok(ledger !== undefined, '组合根必须装配技能预授权台账');
    const sessionId = 'sess-skill-preapproval-clear';

    await new Agent(runtime).runTask('pdf-toolkit 读取 pdf', undefined, undefined, sessionId);

    assert.equal(tools.executed.length, 1, '受信技能预授权必须让 read_file 通过 DenyApproval 门禁（否则工具不会执行）');
    assert.equal(
      ledger.allows(sessionId, callOf('read_file', { path: 'a.pdf' })),
      false,
      '回合收尾必须清空该会话的预授权（一轮结束即失效）',
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
