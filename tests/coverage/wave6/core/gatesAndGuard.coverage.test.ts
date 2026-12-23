/**
 * 覆盖补测（wave6 / 门禁与护栏）：
 *  - `StepDelegationGate`：验签 / 信任根+吊销 / scope / 调用预算 / 审计记录；
 *  - `ToolExecutionGuard`：只读瞬态重试、写类不重试、预取消、看门狗超时、0=关闭、abort 竞速；
 *  - `ToolCallAuditTrail`：审计关闭零开销、开启后 heartbeat/决策/摘要登记与遗忘。
 *
 * 全部内存桩；看门狗用 10ms 级短超时，无真实子进程/网络。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { StepDelegationGate } from '../../../../src/kernel/core/loop/stepDelegationGate.ts';
import { ToolCallAuditTrail } from '../../../../src/kernel/core/loop/toolCallAuditTrail.ts';
import { ToolExecutionGuard } from '../../../../src/kernel/core/loop/toolExecutionGuard.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { DelegationChain } from '../../../../src/kernel/security/delegationChain.ts';
import { delegationChain } from '../../../fixtures/corePorts4d6.ts';
import { CancelledError } from '../../../../src/kernel/core/loop/cancelledError.ts';
import { AuditRecorderFactory } from '../../../../src/kernel/receipts/auditRecorder/auditRecorderFactory.ts';
import type { AgentIdentityPort } from '../../../../src/contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { DelegationToken } from '../../../../src/contracts/ports/runtime/delegation/delegationToken.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { StepAccountingDeps } from '../../../../src/kernel/core/stepTypes/stepAccountingDeps.ts';

/** 确定性身份桩。 */
const identityOf = (id: string): AgentIdentityPort => {
  const sign = (payload: string): string => Buffer.from(`${id}:${payload}`, 'utf8').toString('base64');
  return {
    runtimeId: () => id,
    publicKeySsh: () => `ssh-ed25519 ${id}`,
    sign,
    verify: (payload, signature) => signature === sign(payload),
    signAssertion: () => id,
    verifyAssertion: () => null,
    authorizationHeader: () => `AgentAssertion ${id}`,
  };
};

const signer = identityOf('runtime-1');
const tokenOf = (scopes: readonly string[], maxCalls?: number): DelegationToken =>
  DelegationChain.issueRoot({
    principal: 'local',
    agentId: 'child',
    scopes,
    ttlSeconds: 3600,
    signer,
    ...(maxCalls === undefined ? {} : { maxCalls }),
  });

const recorderOf = (): SessionRecorder =>
  new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 's-gate');

test('StepDelegationGate：无令牌放行；验签失败/信任根失败/吊销都返回 invalid', () => {
  assert.equal(StepDelegationGate.denialOf(undefined, 'read_file'), undefined);
  const token = tokenOf(['read_file']);
  assert.equal(StepDelegationGate.denialOf(token, 'read_file', signer, undefined, undefined, undefined, delegationChain), undefined);
  assert.equal(StepDelegationGate.denialOf(token, 'read_file', identityOf('other'), undefined, undefined, undefined, delegationChain), 'tool.delegation.invalid');

  const trust = { verifierFor: () => signer };
  assert.equal(StepDelegationGate.denialOf(token, 'read_file', undefined, undefined, trust, undefined, delegationChain), undefined);
  assert.equal(
    StepDelegationGate.denialOf(token, 'read_file', undefined, undefined, trust, { isRevoked: () => true }, delegationChain),
    'tool.delegation.invalid',
  );
  assert.equal(
    StepDelegationGate.denialOf(token, 'read_file', undefined, undefined, { verifierFor: () => undefined }, undefined, delegationChain),
    'tool.delegation.invalid',
  );
});

test('StepDelegationGate：scope 收窄与调用预算（放行递增、耗尽拒绝）', () => {
  const token = tokenOf(['read_file'], 1);
  assert.equal(StepDelegationGate.denialOf(token, 'shell', undefined, undefined, undefined, undefined, delegationChain), 'tool.delegation.denied');
  const usage = { used: 0 };
  assert.equal(StepDelegationGate.denialOf(token, 'read_file', undefined, usage, undefined, undefined, delegationChain), undefined);
  assert.equal(usage.used, 1);
  assert.equal(StepDelegationGate.denialOf(token, 'read_file', undefined, usage, undefined, undefined, delegationChain), 'tool.delegation.exhausted');
  assert.match(StepDelegationGate.messageOf('tool.delegation.exhausted', 'read_file'), /预算/u);
  assert.match(StepDelegationGate.messageOf('tool.delegation.invalid', 'read_file'), /验签/u);
  assert.match(StepDelegationGate.messageOf('tool.delegation.denied', 'shell'), /scopes/u);
});

test('StepDelegationGate.recordOf：主体为空时省略 principal；摘要稳定', () => {
  const anonymous = DelegationChain.issueRoot({
    principal: '',
    agentId: 'child',
    scopes: ['read_file'],
    ttlSeconds: 3600,
    signer,
  });
  const record = StepDelegationGate.recordOf(anonymous, 'c1');
  assert.equal(record.kind, 'delegation');
  assert.equal(record.delegationId, 'del:c1');
  assert.equal(record.parentAgentId, signer.runtimeId());
  assert.equal(record.principal, undefined);
  assert.match(record.scopeDigest, /^[0-9a-f]{64}$/u);

  const named = StepDelegationGate.recordOf(tokenOf(['read_file']), 'c2');
  assert.equal(named.principal, 'local');
});

/** 工具端口桩：按脚本返回/抛错。 */
const toolsOf = (steps: ReadonlyArray<() => unknown>): { readonly port: ToolPort; calls: () => number } => {
  let index = 0;
  const port: ToolPort = {
    name: 'guard-stub',
    list: () => [],
    execute: async (_call) => {
      const step = steps[index];
      index += 1;
      if (step === undefined) throw new Error('脚本耗尽');
      const value = step();
      return (await value) as never;
    },
  };
  return { port, calls: () => index };
};

test('ToolExecutionGuard：只读工具瞬态错误重试一次；写类不重试', async () => {
  const read = toolsOf([
    () => Promise.reject(new Error('ECONNRESET')),
    () => ({ callId: 'c1', ok: true, output: 'ok' }),
  ]);
  const guard = new ToolExecutionGuard(read.port, 0);
  const result = await guard.execute({ id: 'c1', name: 'read_file', arguments: {} }, { sessionId: 's' } as never);
  assert.equal(result.ok, true);
  assert.equal(read.calls(), 2);

  const write = toolsOf([() => Promise.reject(new Error('ECONNRESET'))]);
  const writeGuard = new ToolExecutionGuard(write.port, 0);
  await assert.rejects(writeGuard.execute({ id: 'c2', name: 'write_file', arguments: {} }, { sessionId: 's' } as never), /ECONNRESET/u);
  assert.equal(write.calls(), 1);
});

test('ToolExecutionGuard：预取消不启动工具；0=关闭看门狗；abort 竞速抛 CancelledError', async () => {
  const preCancelled = new AbortController();
  preCancelled.abort('user');
  const never = toolsOf([() => new Promise(() => undefined)]);
  const guard = new ToolExecutionGuard(never.port, 0);
  await assert.rejects(
    guard.execute({ id: 'c3', name: 'read_file', arguments: {} }, { sessionId: 's', signal: preCancelled.signal } as never),
    (error: unknown) => CancelledError.is(error),
  );
  assert.equal(never.calls(), 0);

  const quick = toolsOf([() => ({ callId: 'c4', ok: true })]);
  const noWatchdog = new ToolExecutionGuard(quick.port, 0);
  assert.equal((await noWatchdog.execute({ id: 'c4', name: 'shell', arguments: {} }, { sessionId: 's' } as never)).ok, true);

  const controller = new AbortController();
  const slow = toolsOf([() => new Promise(() => undefined)]);
  const racing = new ToolExecutionGuard(slow.port, 0);
  const pending = racing.execute(
    { id: 'c5', name: 'shell', arguments: {} },
    { sessionId: 's', signal: controller.signal } as never,
  );
  controller.abort('user');
  await assert.rejects(pending, (error: unknown) => CancelledError.is(error));
});

test('ToolExecutionGuard：看门狗到点抛超时错误（并 abort 工具）', async () => {
  const hanging = toolsOf([() => new Promise(() => undefined)]);
  const guard = new ToolExecutionGuard(hanging.port, 10);
  await assert.rejects(
    guard.execute({ id: 'c6', name: 'shell', arguments: {} }, { sessionId: 's' } as never),
    /超时|watchdog/u,
  );
});

test('ToolCallAuditTrail：审计关闭时全零开销；开启后 heartbeat/决策/摘要登记', () => {
  const off = new ToolCallAuditTrail({
    recorder: recorderOf(),
    auditRecords: false,
  } as unknown as StepAccountingDeps);
  assert.equal(off.auditRecorder, undefined);
  off.beginBatch('s');
  off.recordDecision({ id: 'c', name: 'read_file', arguments: {} }, 'allow', 'd', 's');
  off.appendDelegation({ kind: 'delegation' } as never);
  assert.equal(off.takeConformal('s', 'c', 'read_file'), undefined);

  const recorder = recorderOf();
  const on = new ToolCallAuditTrail({
    recorder,
    auditRecords: true,
    auditRecorderFactory: new AuditRecorderFactory(),
    policySnapshotHash: 'hash-1',
    auditPrincipal: 'tester',
  } as unknown as StepAccountingDeps);
  assert.ok(on.auditRecorder !== undefined);
  on.beginBatch('s');
  const before = recorder.allEvents().length;
  const digest = on.digestOf({ id: 'c', name: 'read_file', arguments: { path: 'a.ts' } }, 's');
  assert.match(digest, /^[0-9a-f]{64}$/u);
  on.rememberDigest('c', digest);
  const observer = on.approvalObserver();
  observer({ phase: 'request', sessionId: 's', callId: 'c', toolName: 'read_file', target: 'a.ts' });
  on.forgetDigest('c');
  on.recordDecision(
    { id: 'c', name: 'read_file', arguments: { path: 'a.ts' } },
    'allow',
    digest,
    's',
    { authorizationId: 'auth-1', validUntil: '2030-01-01T00:00:00.000Z' } as never,
  );
  assert.ok(recorder.allEvents().length > before, '开启审计后必须落 heartbeat/决策记录');
});
