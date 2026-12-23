/**
 * 覆盖补收口（批次 400b）：`core/toolGate.ts` 残余分支。
 *
 * 基线（rows11）：0 语句 / 8 分支。补的是：`approvalTimeoutMs <= 0` 时直接咨询审批端口
 * （不设定时器）、角色策略放行时不再咨询审批/沙箱。其余防御性 `??` 分支按判别联合契约删除。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { RolePolicyPort } from '../../../../src/contracts/ports/security/rolePolicy/rolePolicyPort.ts';
import type { ApprovalDecision } from '../../../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { SandboxAction } from '../../../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxPort } from '../../../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import { ToolGate } from '../../../../src/kernel/composition/toolGate.ts';

const callOf = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: `call-${name}`,
  name,
  arguments: args,
});

const allowApproval = (): ApprovalPort => ({
  name: 'auto',
  decide: async (): Promise<ApprovalDecision> => 'allow',
});

const allowSandbox = (): SandboxPort => ({
  name: 'allow-all',
  check: async (_action: SandboxAction): Promise<{ readonly allowed: true }> => ({ allowed: true }),
});

test('approvalTimeoutMs <= 0：直接咨询审批端口，不设等待上限', async () => {
  const requests: ApprovalRequest[] = [];
  const approvals: ApprovalPort = {
    name: 'direct',
    decide: async (request: ApprovalRequest): Promise<ApprovalDecision> => {
      requests.push(request);
      return 'allow';
    },
  };
  const gate = new ToolGate({ approvals, sandbox: allowSandbox(), approvalTimeoutMs: 0 });
  assert.equal(await gate.gate(callOf('write_file', { path: 'a.txt', content: 'x' }), 's-direct'), undefined);
  assert.equal(requests.length, 1);
});

test('角色策略放行：继续走审批与沙箱（角色只决定能力边界）', async () => {
  let approvalCalls = 0;
  let sandboxCalls = 0;
  const approvals: ApprovalPort = {
    name: 'spy',
    decide: async (): Promise<ApprovalDecision> => {
      approvalCalls += 1;
      return 'allow';
    },
  };
  const sandbox: SandboxPort = {
    name: 'spy',
    check: async (): Promise<{ readonly allowed: true }> => {
      sandboxCalls += 1;
      return { allowed: true };
    },
  };
  const rolePolicy: RolePolicyPort = {
    decide: () => ({ allow: true }),
    describe: () => ({ allow: [], deny: [] }),
  };
  const gate = new ToolGate({ approvals, sandbox, rolePolicy, role: 'admin' });
  assert.equal(await gate.gate(callOf('write_file', { path: 'a.txt' }), 's-role'), undefined);
  assert.equal(approvalCalls, 1);
  assert.equal(sandboxCalls, 1);
});

test('角色策略拒绝：带出可读原因且不咨询审批', async () => {
  let approvalCalls = 0;
  const approvals: ApprovalPort = {
    name: 'spy',
    decide: async (): Promise<ApprovalDecision> => {
      approvalCalls += 1;
      return 'allow';
    },
  };
  const rolePolicy: RolePolicyPort = {
    decide: () => ({ allow: false, code: 'mutating-denied', reason: '角色 viewer 不允许写' }),
    describe: () => ({ allow: [], deny: [] }),
  };
  const gate = new ToolGate({ approvals, sandbox: allowSandbox(), rolePolicy, role: 'viewer' });
  const denial = await gate.gate(callOf('write_file', { path: 'a.txt' }), 's-role-deny');
  assert.equal(denial?.ok, false);
  assert.match(String(denial?.error), /viewer/u);
  assert.equal(approvalCalls, 0);
});

test('未配置角色策略：角色门禁整体旁路', async () => {
  const gate = new ToolGate({ approvals: allowApproval(), sandbox: allowSandbox() });
  assert.equal(await gate.gate(callOf('read_file', { path: 'a.ts' }), 's-no-role'), undefined);
});
