/**
 * 审批等待上限（2026-12-05 CR P2）。
 *
 * 主审批原有超时，但 CapFlow 确认门与沙箱升级询问没有；端口不返回时整回合永久挂起。
 * 本判据钉住共享实现，并用 ToolGate 的升级路径验证「超时按拒绝」。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ApprovalTimeout } from '../../src/kernel/core/approvalTimeout.ts';
import { ToolGate } from '../../src/kernel/core/toolGate.ts';
import { CancelledError } from '../../src/kernel/core/loop/cancelledError.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { EscalationPort } from '../../src/contracts/ports/runtime/escalation/escalationPort.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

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
