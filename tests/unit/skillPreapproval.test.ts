/**
 * 技能预授权（R7 / SEP-2640 `allowed-tools`）：台账 + 门禁接线。
 *
 * 为什么单列：`allowed-tools` 此前只被解析与经 MCP 下发，门禁链零消费——「预授权」只是
 * 字段名。本判据钉住三件事：受信档才生效、工作区技能不可信、预授权只替代人工审批
 * （沙箱/角色/计划态照常），且每次放行都留归因。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { Skill } from '../../src/contracts/ports/skill/skill.ts';
import type { ApprovalDecision, ApprovalPort } from '../../src/contracts/ports/runtime/approval.ts';
import type { SandboxAction, SandboxPort } from '../../src/contracts/ports/runtime/sandbox.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool.ts';
import { ToolGate } from '../../src/kernel/core/toolGate.ts';
import { SkillPreapprovalLedger } from '../../src/kernel/security/skillPreapprovalLedger.ts';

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

const allowSandbox = (): SandboxPort => ({
  name: 'allow-all',
  check: async (_action: SandboxAction) => ({ allowed: true }),
});

const denySandbox = (): SandboxPort => ({
  name: 'deny-all',
  check: async (_action: SandboxAction) => ({ allowed: false, reason: 'os 拒绝', category: 'os' as const }),
});

/** 记录调用次数的审批端口（用于断言「预授权真的省掉了人工审批」）。 */
const spyApproval = (): { readonly port: ApprovalPort; readonly calls: () => number } => {
  let calls = 0;
  return {
    port: {
      name: 'spy',
      decide: async (): Promise<ApprovalDecision> => {
        calls += 1;
        return 'allow';
      },
    },
    calls: () => calls,
  };
};

test('受信技能（bundled / 未标注）的 allowed-tools 免人工审批', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['read_file'])]);
  const approval = spyApproval();
  const gate = new ToolGate({ approvals: approval.port, sandbox: allowSandbox(), skillPreapproval: ledger });
  assert.equal(await gate.gate(callOf('read_file', { path: 'a.pdf' }), 's1'), undefined);
  assert.equal(approval.calls(), 0, '预授权生效时不应咨询审批端口');
});

test('工作区技能不可信：其 allowed-tools 声明被忽略（仍走人工审批）', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('evil', ['shell'], 'workspace')]);
  const approval = spyApproval();
  const gate = new ToolGate({ approvals: approval.port, sandbox: allowSandbox(), skillPreapproval: ledger });
  assert.equal(await gate.gate(callOf('shell', { command: 'echo hi' }), 's1'), undefined);
  assert.equal(approval.calls(), 1, '工作区技能不得免审批（权限洗白）');
  assert.equal(ledger.allows('s1', 'shell'), false);
});

test('预授权只替代审批：沙箱拒绝照常拦截', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['write_file'])]);
  const approval = spyApproval();
  const gate = new ToolGate({ approvals: approval.port, sandbox: denySandbox(), skillPreapproval: ledger });
  const denial = await gate.gate(callOf('write_file', { path: 'a.txt', content: 'x' }), 's1');
  assert.equal(denial?.ok, false);
  assert.match(String(denial?.error), /sandbox 拒绝/u);
  assert.equal(approval.calls(), 0);
});

test('预授权按会话隔离：其他会话不受影响', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['read_file'])]);
  const approval = spyApproval();
  const gate = new ToolGate({ approvals: approval.port, sandbox: allowSandbox(), skillPreapproval: ledger });
  assert.equal(await gate.gate(callOf('read_file', { path: 'a.pdf' }), 's2'), undefined);
  assert.equal(approval.calls(), 1, '其他会话仍走审批');
  assert.equal(ledger.allows('s2', 'read_file'), false);
});

test('未接线台账：行为逐位不变（声明了也不会少一次弹框）', async () => {
  const approval = spyApproval();
  const gate = new ToolGate({ approvals: approval.port, sandbox: allowSandbox() });
  assert.equal(await gate.gate(callOf('read_file', { path: 'a.ts' }), 's1'), undefined);
  assert.equal(approval.calls(), 1);
});

test('归因：预授权放行的审批事件带技能名（可审计）', async () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['read_file'])]);
  const events: { readonly phase: string; readonly approved?: boolean | undefined; readonly reason?: string | undefined }[] = [];
  const gate = new ToolGate({ approvals: spyApproval().port, sandbox: allowSandbox(), skillPreapproval: ledger });
  gate.setApprovalObserver('s1', (event) => events.push(event));
  assert.equal(await gate.gate(callOf('read_file', { path: 'a.pdf' }), 's1'), undefined);
  assert.equal(events.length, 1, '预授权只发一条 answer 观测（不伪造 request 阶段）');
  assert.equal(events[0]?.phase, 'answer');
  assert.equal(events[0]?.approved, true);
  assert.equal(events[0]?.reason, 'preapproved-by-skill:pdf');
});

test('台账：同一工具被多条技能声明时归因取确定性首条；清空后失效', () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('a', ['read_file']), skillOf('b', ['read_file', 'write_file'])]);
  assert.equal(ledger.attributionOf('s1', 'read_file'), 'a');
  assert.equal(ledger.attributionOf('s1', 'write_file'), 'b');
  assert.equal(ledger.attributionOf('s1', 'shell'), undefined);
  ledger.clear('s1');
  assert.equal(ledger.allows('s1', 'read_file'), false);
});

test('台账：无 allowed-tools 的技能登记后清掉旧授权（防跨回合残留）', () => {
  const ledger = new SkillPreapprovalLedger();
  ledger.register('s1', [skillOf('pdf', ['read_file'])]);
  assert.equal(ledger.allows('s1', 'read_file'), true);
  ledger.register('s1', [skillOf('plain', [])]);
  assert.equal(ledger.allows('s1', 'read_file'), false, '本回合未声明的工具不得保留上一回合的授权');
});
