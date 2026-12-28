/**
 * 审批等待上限（2026-12-05 CR P2）。
 *
 * 主审批原有超时，但 CapFlow 确认门与沙箱升级询问没有；端口不返回时整回合永久挂起。
 * 本判据钉住共享实现，并用 ToolGate 的升级路径验证「超时按拒绝」。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ApprovalTimeout } from '../../src/kernel/core/approvalTimeout.ts';
import { ToolGate } from '../../src/kernel/composition/toolGate.ts';
import { MemoryPlan } from '../../src/kernel/adapters/plan/memoryPlan.ts';
import { AgentResumeGate } from '../../src/kernel/core/agent/agentResumeGate.ts';
import { ApprovalSuspendedError } from '../../src/contracts/errors/approvalSuspendedError.ts';
import { CancelledError } from '../../src/foundation/cancelledError.ts';
import { StepCancellation } from '../../src/foundation/stepCancellation.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { EscalationPort } from '../../src/contracts/ports/runtime/escalation/escalationPort.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

test('审批等待开始前或结果交付前发生取消时，迟到的结果不得生效', async () => {
  const cancel = () => new Error('cancelled');
  await assert.rejects(StepCancellation.wait(Promise.reject(new Error('late')), AbortSignal.abort(), cancel), /cancelled/);
  const controller = new AbortController();
  const pending = StepCancellation.wait(Promise.resolve('allow'), controller.signal, cancel);
  queueMicrotask(() => controller.abort());
  await assert.rejects(pending, /cancelled/);
});

test('ApprovalTimeout.decision：先到者胜；超时返回 fallback', async () => {
  assert.equal(await ApprovalTimeout.decision(Promise.resolve('allow'), 50, 'deny'), 'allow');
  const pending = new Promise<'allow' | 'deny'>(() => undefined);
  assert.equal(await ApprovalTimeout.decision(pending, 10, 'deny'), 'deny');
});

test('ApprovalTimeout.decision：<=0 / 非有限值不限时，原样等待', async () => {
  assert.equal(await ApprovalTimeout.decision(Promise.resolve('allow'), 0, 'deny'), 'allow');
  assert.equal(
    await ApprovalTimeout.decision(Promise.resolve('allow'), Number.POSITIVE_INFINITY, 'deny'),
    'allow',
  );
});

test('旧订阅解除不影响新观察者，恢复升级许可仍须经过提权沙箱', async () => {
  const approvals: ApprovalPort = { name: 'approve', decide: async () => 'allow' };
  const sandbox: SandboxPort = { name: 'deny', check: async () => ({ allowed: false, reason: 'policy-denied', category: 'path' }) };
  const escalation = { name: 'unexpected', decide: async () => assert.fail('不应重复询问') } as EscalationPort;
  let elevated = 0;
  const elevatedSandbox = { name: 'elevated', check: async () => {
    elevated++;
    return { allowed: true };
  } } as SandboxPort;
  const gate = new ToolGate({ approvals, sandbox, escalation, elevatedSandbox });
  const phases: string[] = [];
  const old = gate.setApprovalObserver('s', () => assert.fail('已被替换'));
  const release = gate.setApprovalObserver('s', (event) => phases.push(event.phase));
  old();
  const result = await AgentResumeGate.run('s',
    [{ requestId: 'tool', kind: 'escalation', action: 'approve', resumeToken: 'once' }],
    () => gate.gate({ id: 'tool:resume', name: 'read_file', arguments: { path: 'file' } }, 's'));
  release();
  assert.equal(result, undefined);
  assert.equal(elevated, 1);
  assert.deepEqual(phases, ['request', 'answer']);
});

test('写操作仅在当前会话的计划获批后放行', async () => {
  const plan = new MemoryPlan();
  const gate = new ToolGate({
    approvals: { name: 'allow', decide: async () => 'allow' },
    sandbox: { name: 'allow', check: async () => ({ allowed: true }) },
    planMode: true, plan,
  });
  const call = { id: 'write', name: 'write_file', arguments: { path: 'test.ts', content: 'fixture' } };
  plan.write({ steps: [{ description: '创建文件' }] }, 's');
  assert.match((await gate.gate(call, 's'))?.error ?? '', /未批准/u);
  plan.present('s');
  plan.decide('approve', 's');
  assert.equal(await gate.gate(call, 's'), undefined);
  assert.match((await gate.gate(call, 'other'))?.error ?? '', /未提交计划/u);
});

test('无调用 ID 的审批超时后可挂起并生成请求 ID', async () => {
  const gate = new ToolGate({
    approvals: { name: 'hang', decide: () => new Promise(() => undefined) },
    sandbox: { name: 'allow', check: async () => ({ allowed: true }) } as SandboxPort,
    approvalTimeoutMs: 5, onApprovalTimeout: 'suspend',
  });
  // 模拟缺失 id 的旧调用，正常类型化请求始终携带 id。
  const call = { name: 'read_file', arguments: { path: 'a' } } as unknown as ToolCall;
  await assert.rejects(gate.gate(call, 's'), (error: unknown) => {
    assert.ok(error instanceof ApprovalSuspendedError);
    assert.match(error.pendingRequest.requestId, /^s:read_file:\d+$/u);
    return true;
  });
});

test('ToolGate 升级询问：端口不返回 ⇒ 超时按拒绝，不挂起整回合', async () => {
  const approvals = { name: 'auto', decide: async () => 'allow' } as unknown as ApprovalPort;
  const sandbox = {
    name: 'deny',
    check: async () => ({ allowed: false, reason: 'policy-denied' }),
  } as unknown as SandboxPort;
  const escalation = {
    name: 'hang',
    decide: () => new Promise(() => undefined),
  } as unknown as EscalationPort;
  const gate = new ToolGate({ approvals, sandbox, escalation, approvalTimeoutMs: 10 });
  const call: ToolCall = { id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } };
  const result = await gate.gate(call, 's-timeout');
  assert.equal(result?.ok, false);
});

test('ToolGate 主审批：取消信号打断等待并撤销挂起请求（timeout=0 也能 Stop）', async () => {
  let discarded = 0;
  const approvals = {
    name: 'hang',
    decide: () => new Promise(() => undefined),
    discard: () => {
      discarded += 1;
    },
  } as unknown as ApprovalPort;
  const sandbox = { name: 'allow', check: async () => ({ allowed: true }) } as unknown as SandboxPort;
  const gate = new ToolGate({ approvals, sandbox, approvalTimeoutMs: 0 });
  const controller = new AbortController();
  const pending = gate.gate(
    { id: 'c-abort', name: 'read_file', arguments: { path: 'a.ts' } },
    's-abort',
    controller.signal,
  );
  controller.abort('stop');
  await assert.rejects(pending, (error: unknown) => CancelledError.is(error));
  assert.equal(discarded, 1, '放弃等待后必须调用 discard（迟到裁决不得写回缓存）');
});
