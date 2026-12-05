/**
 * 审批等待上限：端口不返回时按拒绝处理，回合不得永久挂起。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ApprovalDecision, ApprovalPort, ApprovalRequest } from '../../src/contracts/ports/runtime/approval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { ToolGate } from '../../src/kernel/core/toolGate.ts';

const neverAnswer: ApprovalPort = {
  name: 'never-answering',
  decide: (_request: ApprovalRequest): Promise<ApprovalDecision> => new Promise<ApprovalDecision>(() => undefined),
};

test('审批超时按拒绝处理（fail-closed，不挂死回合）', async () => {
  const gate = new ToolGate({
    approvals: neverAnswer,
    sandbox: new PassthroughSandbox(),
    approvalTimeoutMs: 20,
  });
  const denial = await gate.gate(
    { id: 'c1', name: 'write_file', arguments: { path: 'a.txt', content: 'x' } },
    'sess-timeout',
  );
  assert.ok(denial !== undefined, '超时必须返回拒绝结果而不是永不返回');
  assert.equal(denial.ok, false);
  assert.match(denial.error ?? '', /策略拒绝|拒绝/u);
});

test('审批超时会撤销等待中的裁决（迟到 allow 不得被缓存）', async () => {
  const discarded: string[] = [];
  const port: ApprovalPort = {
    name: 'never-answering-with-discard',
    decide: (): Promise<ApprovalDecision> => new Promise<ApprovalDecision>(() => undefined),
    discard: (request: ApprovalRequest): void => { discarded.push(request.target); },
  };
  const gate = new ToolGate({
    approvals: port,
    sandbox: new PassthroughSandbox(),
    approvalTimeoutMs: 20,
  });
  await gate.gate(
    { id: 'c2', name: 'write_file', arguments: { path: 'b.txt', content: 'x' } },
    'sess-timeout',
  );
  assert.deepEqual(discarded, ['b.txt']);
});
