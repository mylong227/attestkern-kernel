/**
 * 委托令牌绑定收口（R4/p06-2 + R4/p06-3）：
 *
 *  1. `issuerId` 必须与签名 `kid` 同一主体——否则任一受信 issuer 都能签出
 *     `issuerId: "<另一 agent>"` 的令牌并通过复核，AAT 的 parentAgentId 便无法证伪；
 *  2. AAT 委派记录必须带**令牌身份**（`tokenId`）与签名 kid，审计可回溯到被验签/吊销的令牌；
 *  3. 日期字段不可解析时 **fail-closed**（旧实现 `now < NaN` 恒 false ⇒ 畸形即永久委派）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { DelegationChain } from '../../src/kernel/security/delegationChain.ts';
import { StepDelegationGate } from '../../src/kernel/core/loop/stepDelegationGate.ts';
import { Ed25519AgentIdentity } from '../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';
import { Jcs } from '../../src/receipts.ts';
import type { DelegationToken } from '../../src/contracts/ports/runtime/delegation/delegationToken.ts';

const identity = (runtimeId: string): Ed25519AgentIdentity =>
  new Ed25519AgentIdentity({ agentRuntimeId: runtimeId });

const rootOf = (runtimeId = 'agent-a'): { token: DelegationToken; signer: Ed25519AgentIdentity } => {
  const signer = identity(runtimeId);
  const token = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-child',
    scopes: ['read_file', 'write_file'],
    ttlSeconds: 3_600,
    signer,
  });
  return { token, signer };
};

/** 手工签一枚 issuerId 与 kid 不一致的令牌（模拟「受信 issuer 冒用他人 id」）。 */
const foreignIssuerToken = (signer: Ed25519AgentIdentity): DelegationToken => {
  const now = Date.now();
  const unsigned = {
    v: 1 as const,
    tokenId: 'del:forged-issuer',
    issuerId: 'agent-someone-else',
    principal: 'user:alice',
    agentId: 'agent-child',
    parentTokenHash: null,
    depth: 0,
    maxDepth: 3,
    authority: { scopes: ['read_file'] },
    issuedAt: new Date(now - 1_000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
  };
  return {
    ...unsigned,
    signature: { alg: 'Ed25519', kid: signer.runtimeId(), sig: signer.sign(Jcs.serialize(unsigned)) },
  };
};

test('R4/p06-2：签名合法但 issuerId ≠ signature.kid 的令牌必须被拒（ISSUER_MISMATCH）', () => {
  const { signer } = rootOf();
  const forged = foreignIssuerToken(signer);
  const verdict = DelegationChain.verify(forged, signer);
  assert.equal(verdict.ok, false, 'issuerId 可在签署时任意填写 ⇒ 必须 fail-closed');
  assert.deepEqual(
    verdict.problems.map((problem) => problem.code),
    ['ISSUER_MISMATCH'],
    '签名本身有效，唯一的问题是 issuer 与 kid 不一致',
  );
});

test('R4/p06-2：诚实令牌（issuerId = kid）不受影响，衰减链照常复核', () => {
  const { token, signer } = rootOf();
  assert.equal(DelegationChain.verify(token, signer).ok, true);
  const childSigner = identity('agent-b');
  const child = DelegationChain.attenuate(token, {
    agentId: 'agent-grandchild',
    scopes: ['read_file'],
    parentSigner: signer,
    childSigner,
    ttlSeconds: 600,
  });
  assert.equal(DelegationChain.verify(child, childSigner).ok, true);
  assert.equal(DelegationChain.verifyChain([token, child], [signer, childSigner]).ok, true);
});

test('R4/p06-2：AAT 委派记录带 tokenId 与签名 kid（审计可回溯到被验签令牌）', () => {
  const { token, signer } = rootOf();
  const record = StepDelegationGate.recordOf(token, 'call-1');
  assert.equal(record.delegationId, 'del:call-1', '调用定位锚不变');
  assert.equal(record.delegationTokenId, token.tokenId, '令牌身份必须落记录');
  assert.equal(record.issuerKid, signer.runtimeId());
  assert.equal(record.parentAgentId, token.issuerId);
  assert.notEqual(record.delegationTokenId, record.delegationId, '令牌身份不得与调用锚混用');
});

test('R4/p06-3：日期不可解析 ⇒ MALFORMED_FIELD（不再静默永久有效）', () => {
  const { token, signer } = rootOf();
  for (const field of ['issuedAt', 'expiresAt'] as const) {
    const verdict = DelegationChain.verify({ ...token, [field]: 'never' }, signer);
    assert.equal(verdict.ok, false, `${field}=never 必须被拒`);
    assert.ok(
      verdict.problems.some(
        (problem) => problem.code === 'MALFORMED_FIELD' && problem.detail.includes(field),
      ),
      `${field} 应给 MALFORMED_FIELD 机读码，实际：${JSON.stringify(verdict.problems)}`,
    );
  }
  // 其它畸形：语义反转的窗口（iat 晚于 exp）同样拒绝。
  const inverted = DelegationChain.verify(
    { ...token, issuedAt: token.expiresAt, expiresAt: token.issuedAt },
    signer,
  );
  assert.equal(inverted.ok, false);
  assert.ok(inverted.problems.some((problem) => problem.code === 'MALFORMED_FIELD'));
});

test('R4/p06-3：maxDepth 非整数/NaN ⇒ MALFORMED_FIELD（不做 NaN 比较）', () => {
  const { token, signer } = rootOf();
  const fractional = DelegationChain.verify({ ...token, maxDepth: 3.5 }, signer);
  assert.equal(fractional.ok, false);
  assert.ok(fractional.problems.some((problem) => problem.code === 'MALFORMED_FIELD'));
  // NaN 连 JCS 都无法序列化：复核必须 fail-closed 返回问题码，而不是抛 JcsError。
  const nan = DelegationChain.verify({ ...token, maxDepth: Number.NaN }, signer);
  assert.equal(nan.ok, false);
  assert.ok(nan.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('R4/p06-3：衰减链不因畸形父有效期而放行（attenuate fail-closed）', () => {
  const { token, signer } = rootOf();
  const malformedParent: DelegationToken = { ...token, expiresAt: 'never' };
  assert.throws(
    () =>
      DelegationChain.attenuate(malformedParent, {
        agentId: 'agent-child',
        scopes: ['read_file'],
        parentSigner: signer,
        childSigner: identity('agent-b'),
      }),
    /DELEGATION_PARENT_INVALID/u,
  );
});

test('R4/p06-3：整链复核对畸形子有效期给 MALFORMED_FIELD（EXPIRY_ESCALATION 不再漏判）', () => {
  const { token, signer } = rootOf();
  const childSigner = identity('agent-b');
  const child = DelegationChain.attenuate(token, {
    agentId: 'agent-grandchild',
    scopes: ['read_file'],
    parentSigner: signer,
    childSigner,
    ttlSeconds: 600,
  });
  const chain = [token, { ...child, expiresAt: 'never' }];
  const verdict = DelegationChain.verifyChain(chain, [signer, childSigner]);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'MALFORMED_FIELD'));
});

test('R4/p06-3：到期判定仍按真实时间窗生效（合法令牌不受影响）', () => {
  const signer = identity('agent-a');
  const token = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-child',
    scopes: ['read_file'],
    ttlSeconds: 60,
    signer,
    now: new Date('2026-12-12T00:00:00.000Z'),
  });
  assert.equal(
    DelegationChain.verify(token, signer, { now: new Date('2026-12-12T00:00:30.000Z') }).ok,
    true,
  );
  const expired = DelegationChain.verify(token, signer, {
    now: new Date('2026-12-12T00:02:00.000Z'),
  });
  assert.equal(expired.ok, false);
  assert.ok(expired.problems.some((problem) => problem.code === 'EXPIRED'));
});
