/**
 * 覆盖补测（wave6 / CTA 门禁）：`core/loop/stepCtaEnforcer.ts`——
 * off 零成本、shadow 留证、enforce 缺回执/回执过期/摘要不符/scope 覆盖、
 * step-up 端口抛错 fail-closed、审计与签名信封。
 *
 * 污点由内存事件流折叠（真实 ContextTaint 实现）；step-up 端口为桩。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { StepCtaEnforcer } from '../../../../src/kernel/core/loop/stepCtaEnforcer.ts';
import { AuditRecorder } from '../../../../src/kernel/receipts/auditRecorder.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { taintEvaluator, ctaAttestationBuilder } from '../../../fixtures/corePorts4d6.ts';
import type { AgentIdentityPort } from '../../../../src/contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { StepUpReceipt } from '../../../../src/contracts/ports/security/contextTaint/stepUpReceipt.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';

const SESSION = 's-cta';

/** 造一条事件。 */
const eventOf = (type: SessionEvent['type'], payload: unknown): SessionEvent => ({
  id: `e-${type}-${Math.random().toString(36).slice(2)}`,
  type,
  sessionId: SESSION,
  timestamp: '2026-01-01T00:00:00.000Z',
  payload,
});

/** 污点事件流：web_fetch（external）输出一段数据 ⇒ UNTRUSTED_INGESTED。 */
const taintedEvents = (): SessionEvent[] => [
  eventOf('tool_call', { callId: 'c-web', name: 'web_fetch' }),
  eventOf('tool_result', { callId: 'c-web', ok: true, output: '来自外部的不可信数据内容' }),
];

/** 造 receipt。 */
const receiptOf = (overrides: Partial<StepUpReceipt> = {}): StepUpReceipt => ({
  receiptId: 'r1',
  decisionId: 'dec:c1',
  requestDigest: 'digest',
  approverId: 'human',
  approvedAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2030-01-01T00:00:00.000Z',
  scope: [],
  ...overrides,
});

/** 造调用。 */
const callOf = (name: string): ToolCall => ({ id: 'c1', name, arguments: {} });

/** 确定性身份桩。 */
const identityOf = (): AgentIdentityPort => {
  const sign = (payload: string): string => Buffer.from(payload, 'utf8').toString('base64');
  return {
    runtimeId: () => 'runtime-cta',
    publicKeySsh: () => 'ssh-ed25519 runtime-cta',
    sign,
    verify: (payload, signature) => signature === sign(payload),
    signAssertion: () => 'assertion',
    verifyAssertion: () => null,
    authorizationHeader: () => 'AgentAssertion x',
  };
};

test('StepCtaEnforcer：off 档零成本；taint 未准备时 check 直接放行', async () => {
  const off = new StepCtaEnforcer({ taintEvaluator, attestationBuilder: ctaAttestationBuilder, mode: 'off' });
  off.prepare(taintedEvents());
  assert.equal(await off.check(callOf('shell'), 'digest'), undefined);

  const unready = new StepCtaEnforcer({ taintEvaluator, attestationBuilder: ctaAttestationBuilder, mode: 'enforce' });
  assert.equal(await unready.check(callOf('shell'), 'digest'), undefined);
  assert.equal(unready.attestationFor('c1'), undefined);
  assert.deepEqual(unready.withAttestation({ sessionId: SESSION } as never, 'c1'), { sessionId: SESSION });
});

test('StepCtaEnforcer：shadow 下高风险调用只留证不拦截；withAttestation 注入信封', () => {
  const enforcer = new StepCtaEnforcer({ taintEvaluator, attestationBuilder: ctaAttestationBuilder, mode: 'shadow' });
  enforcer.prepare(taintedEvents());
  return enforcer.check(callOf('shell'), 'digest').then((denial) => {
    assert.equal(denial, undefined);
    const attestation = enforcer.attestationFor('c1');
    assert.ok(attestation !== undefined);
    const context = enforcer.withAttestation({ sessionId: SESSION } as never, 'c1');
    assert.equal((context as { ctxIsolation?: unknown }).ctxIsolation, attestation);
  });
});

test('StepCtaEnforcer：enforce 缺 step-up 端口/回执无效 ⇒ policy-denial；只读不需要回执', async () => {
  const noPort = new StepCtaEnforcer({ taintEvaluator, attestationBuilder: ctaAttestationBuilder, mode: 'enforce' });
  noPort.prepare(taintedEvents());
  const denied = await noPort.check(callOf('shell'), 'digest');
  assert.equal(denied?.ok, false);
  assert.equal(denied?.errorCode, 'policy-denial');

  const readOnly = await noPort.check(callOf('read_file'), 'digest');
  assert.equal(readOnly, undefined);
});

test('StepCtaEnforcer：step-up 端口抛错按未批准（fail-closed）', async () => {
  const enforcer = new StepCtaEnforcer({
    taintEvaluator,
    attestationBuilder: ctaAttestationBuilder,
    mode: 'enforce',
    stepUp: {
      authorize: async () => {
        throw new Error('审批服务 500');
      },
    },
  });
  enforcer.prepare(taintedEvents());
  const denial = await enforcer.check(callOf('shell'), 'digest');
  assert.equal(denial?.ok, false);
});

test('StepCtaEnforcer：回执摘要不符/过期/scope 不覆盖都拒绝；空 scope 与通配/前缀放行', async () => {
  const enforcer = new StepCtaEnforcer({ taintEvaluator, attestationBuilder: ctaAttestationBuilder, mode: 'enforce' });
  enforcer.prepare(taintedEvents());

  const cases: ReadonlyArray<{ readonly receipt: StepUpReceipt; readonly allowed: boolean }> = [
    { receipt: receiptOf({ requestDigest: 'other' }), allowed: false },
    { receipt: receiptOf({ expiresAt: '2000-01-01T00:00:00.000Z' }), allowed: false },
    { receipt: receiptOf({ expiresAt: 'not-a-date' }), allowed: false },
    { receipt: receiptOf({ scope: [] }), allowed: true },
    { receipt: receiptOf({ scope: ['*'] }), allowed: true },
    { receipt: receiptOf({ scope: ['shell'] }), allowed: true },
    { receipt: receiptOf({ scope: ['she*'] }), allowed: true },
    { receipt: receiptOf({ scope: ['read_file'] }), allowed: false },
  ];
  for (const entry of cases) {
    const withPort = new StepCtaEnforcer({
      taintEvaluator,
      attestationBuilder: ctaAttestationBuilder,
      mode: 'enforce',
      stepUp: { authorize: async () => entry.receipt },
    });
    withPort.prepare(taintedEvents());
    const denial = await withPort.check(callOf('shell'), 'digest');
    assert.equal(denial === undefined, entry.allowed, JSON.stringify(entry.receipt));
  }
});

test('强制审批通过后审计与工具证明绑定同一回执摘要', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION);
  const audit = AuditRecorder.fromSink(recorder);
  const enforcer = new StepCtaEnforcer({ taintEvaluator, attestationBuilder: ctaAttestationBuilder, mode: 'enforce', audit, stepUp: { authorize: async () => receiptOf() } });
  enforcer.prepare(taintedEvents());
  assert.equal(await enforcer.check(callOf('shell'), 'digest'), undefined);
  const hash = enforcer.attestationFor('c1')?.stepUpReceiptHash;
  assert.ok(hash);
  const event = recorder.allEvents().find((entry) => entry.type === 'audit');
  assert.equal((event?.payload as { record: { stepUpReceiptHash: string } }).record.stepUpReceiptHash, hash);
});

test('StepCtaEnforcer：审计开启写 context_taint；签名身份写进信封', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION);
  const audit = AuditRecorder.fromSink(recorder);
  const enforcer = new StepCtaEnforcer({ taintEvaluator, attestationBuilder: ctaAttestationBuilder, mode: 'shadow', audit, signer: identityOf() });
  enforcer.prepare(taintedEvents());
  await enforcer.check(callOf('shell'), 'digest');
  const attestation = enforcer.attestationFor('c1');
  assert.ok(attestation?.signature !== undefined, '提供签名身份时信封必须签名');
  const taints = recorder
    .allEvents()
    .filter(
      (event) =>
        event.type === 'audit' &&
        (event.payload as { record?: { kind?: string } }).record?.kind === 'context_taint',
    );
  assert.equal(taints.length, 1);
});
