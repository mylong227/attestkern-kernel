import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { AuthZenDecisionPort } from '../../src/contracts/ports/security/authzen/authZenDecisionPort.ts';
import type { AuthZenDecisionResponse } from '../../src/contracts/ports/security/authzen/authZenDecisionResponse.ts';
import type { AuthZenRequest } from '../../src/contracts/ports/security/authzen/authZenRequest.ts';
import { AuthZenFactsProjector } from '../../src/kernel/adapters/policy/authZenFactsProjector.ts';
import { AuthZenFloorPolicy } from '../../src/kernel/adapters/policy/authZenFloorPolicy.ts';
import { AuthZenRequestGuard } from '../../src/kernel/adapters/policy/authZenRequestGuard.ts';

const request = (overrides: Partial<AuthZenRequest> = {}): AuthZenRequest => {
  return {
    subject: { id: 'user-1', roles: ['operator'], tenant: 'acme' },
    action: { name: 'tool:invoke', attributes: { tool: 'shell' } },
    resource: { type: 'tool', id: 'shell' },
    context: { requestId: 'req-1', timestamp: '2026-12-16T10:00:00Z' },
    ...overrides,
  };
};

const response = (
  decision: AuthZenDecisionResponse['decision'],
  status: AuthZenDecisionResponse['status'],
  policyVersion = 'v1',
): AuthZenDecisionResponse => {
  return {
    decision,
    status,
    reasons: [`${decision}/${status}`],
    policyVersion,
    policyHash: 'a'.repeat(64),
  };
};

const pdp = (value: AuthZenDecisionResponse): AuthZenDecisionPort => {
  return { evaluate: () => value };
};

const PIN = 'a'.repeat(64);
const pinned = { expectedPolicyHash: PIN } as const;

test('P1-E floor 组合器：floor permit + 外部 permit 才 permit，且保留版本摘要', async () => {
  const combiner = new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    pdp(response('permit', 'matched', 'ext-2')),
    pinned,
  );
  const verdict = await combiner.decide(request());
  assert.equal(verdict.effective, 'permit');
  assert.equal(verdict.divergence, false);
  assert.equal(verdict.external?.policyVersion, 'ext-2');
  assert.equal(verdict.floor.decision, 'permit');
  assert.equal(verdict.mode, 'enforce');
});

test('P1-E floor 不可被放宽：floor deny/ask 时外部 permit 不得放行', async () => {
  const external = pdp(response('permit', 'matched'));
  const deny = await new AuthZenFloorPolicy(pdp(response('deny', 'matched')), external, pinned).decide(request());
  assert.equal(deny.effective, 'deny');
  assert.equal(deny.externalWouldBe, 'permit');
  assert.equal(deny.divergence, true);
  const ask = await new AuthZenFloorPolicy(pdp(response('ask', 'matched')), external, pinned).decide(request());
  assert.equal(ask.effective, 'ask');
  const askPlusDeny = await new AuthZenFloorPolicy(
    pdp(response('ask', 'matched')),
    pdp(response('deny', 'matched')),
    pinned,
  ).decide(request());
  assert.equal(askPlusDeny.effective, 'deny');
});

test('P1-E floor 收紧外部：floor permit 时外部 deny/ask 生效', async () => {
  const deny = await new AuthZenFloorPolicy(
    pdp(response('permit', 'not-applicable')),
    pdp(response('deny', 'matched')),
    pinned,
  ).decide(request());
  assert.equal(deny.effective, 'deny');
  const ask = await new AuthZenFloorPolicy(
    pdp(response('permit', 'not-applicable')),
    pdp(response('ask', 'matched')),
    pinned,
  ).decide(request());
  assert.equal(ask.effective, 'ask');
});

test('P1-E 外部评估出错一律 fail-closed（异常 / 错误态 / 形状非法 / 错误 permit 均拒绝）', async () => {
  const throwing: AuthZenDecisionPort = {
    evaluate: () => {
      throw new Error('pdp down');
    },
  };
  const base = new AuthZenFloorPolicy(pdp(response('permit', 'matched')), throwing, pinned);
  const thrown = await base.decide(request());
  assert.equal(thrown.effective, 'deny');
  assert.equal(thrown.external?.status, 'error');
  assert.match(thrown.external?.reasons.join(' ') ?? '', /pdp down/);
  const errorState = await new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    pdp(response('deny', 'error')),
    pinned,
  ).decide(request());
  assert.equal(errorState.effective, 'deny');
  const badShape = await new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    pdp({ ...response('permit', 'matched'), policyHash: 'BAD' }),
    pinned,
  ).decide(request());
  assert.equal(badShape.effective, 'deny');
  const onAsk = await new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    throwing,
    { onExternalError: 'ask', expectedPolicyHash: PIN },
  ).decide(request());
  assert.equal(onAsk.effective, 'ask');
});

test('P1-E 属性缺失专项：四元组不完整直接 deny，且不触碰任何 PDP', async () => {
  let called = 0;
  const counted: AuthZenDecisionPort = {
    evaluate: () => {
      called += 1;
      return response('permit', 'matched');
    },
  };
  const verdict = await new AuthZenFloorPolicy(counted, counted).decide(
    request({ context: { timestamp: 'not-a-date' } }),
  );
  assert.equal(verdict.effective, 'deny');
  assert.equal(called, 0);
  assert.equal(AuthZenRequestGuard.inspect(request()).length, 0);
});

test('P1-E evaluate-only 影子模式：记录分歧但不改变生效决定', async () => {
  const combiner = new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    pdp(response('deny', 'matched', 'strict-7')),
    { mode: 'evaluate-only', expectedPolicyHash: PIN },
  );
  const verdict = await combiner.decide(request());
  assert.equal(verdict.effective, 'permit', '影子模式不得收紧');
  assert.equal(verdict.externalWouldBe, 'deny');
  assert.equal(verdict.divergence, true);
  assert.equal(verdict.external?.policyVersion, 'strict-7');
});

test('P1-E 事实投影：四组属性带前缀互不覆盖', () => {
  const facts = AuthZenFactsProjector.project(
    request({
      subject: { id: 's', roles: ['r'], attributes: { level: '3' } },
      action: { name: 'a', attributes: { level: '1' } },
      resource: { type: 't', id: 'r', attributes: { level: '2' } },
      context: { timestamp: '2026-12-16T00:00:00Z', attributes: { level: '4' } },
    }),
  );
  assert.deepEqual(
    [facts['subject.attr.level'], facts['action.attr.level'], facts['resource.attr.level'], facts['context.attr.level']],
    ['3', '1', '2', '4'],
  );
});
