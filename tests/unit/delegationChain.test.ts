/**
 * 可衰减委托链：根签发 / 子衰减 / 整链离线复核；越权、换主体、篡改父哈希、过期升级均拒绝。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { DelegationChain } from '../../src/receipts.ts';
import { Ed25519AgentIdentity } from '../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';
import { StepDelegationGate } from '../../src/kernel/core/loop/stepDelegationGate.ts';

const now = new Date('2026-11-09T00:00:00.000Z');

const setup = () => {
  const root = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-root' });
  const child = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-child' });
  const grandchild = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-grand' });
  return { root, child, grandchild };
};

test('DelegationChain：根 → 子 → 孙 的 scope/过期/深度逐跳衰减', () => {
  const { root, child, grandchild } = setup();
  const rootToken = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-root',
    scopes: ['read_*', 'write_file'],
    maxDepth: 3,
    maxCalls: 10,
    ttlSeconds: 300,
    now,
    signer: root,
  });
  assert.equal(DelegationChain.verify(rootToken, root, { now }).ok, true);
  const childToken = DelegationChain.attenuate(rootToken, {
    agentId: 'agent-child',
    scopes: ['read_file'],
    maxCalls: 5,
    ttlSeconds: 100,
    now: new Date(now.getTime() + 1000),
    parentSigner: root,
    childSigner: child,
  });
  const grandToken = DelegationChain.attenuate(childToken, {
    agentId: 'agent-grand',
    scopes: ['read_file'],
    ttlSeconds: 50,
    now: new Date(now.getTime() + 2000),
    parentSigner: child,
    childSigner: grandchild,
  });
  const verdict = DelegationChain.verifyChain([rootToken, childToken, grandToken], [root, child, grandchild], {
    now: new Date(now.getTime() + 3000),
  });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(grandToken.principal, 'user:alice');
  assert.equal(grandToken.depth, 2);
  assert.equal(grandToken.parentTokenHash, DelegationChain.hashOf(childToken));
});

test('DelegationChain：scope 升级 / 过期升级 / 深度超限必须拒绝', () => {
  const { root, child } = setup();
  const rootToken = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-root',
    scopes: ['read_file'],
    maxDepth: 1,
    ttlSeconds: 60,
    now,
    signer: root,
  });
  assert.throws(
    () =>
      DelegationChain.attenuate(rootToken, {
        agentId: 'agent-child',
        scopes: ['read_*'],
        now,
        parentSigner: root,
        childSigner: child,
      }),
    /SCOPE_ESCALATION/,
  );
  assert.throws(
    () =>
      DelegationChain.attenuate(rootToken, {
        agentId: 'agent-child',
        scopes: ['read_file'],
        ttlSeconds: 120,
        now,
        parentSigner: root,
        childSigner: child,
      }),
    /EXPIRY_ESCALATION/,
  );
  const childToken = DelegationChain.attenuate(rootToken, {
    agentId: 'agent-child',
    scopes: ['read_file'],
    ttlSeconds: 30,
    now,
    parentSigner: root,
    childSigner: child,
  });
  const third = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-third' });
  assert.throws(
    () =>
      DelegationChain.attenuate(childToken, {
        agentId: 'agent-third',
        scopes: ['read_file'],
        now,
        parentSigner: child,
        childSigner: third,
      }),
    /DEPTH_EXCEEDED/,
  );
});

test('DelegationChain：换主体 / 改父哈希 / 换签名者 / 过期均可检出', () => {
  const { root, child, grandchild } = setup();
  const rootToken = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-root',
    scopes: ['read_file'],
    maxDepth: 3,
    ttlSeconds: 60,
    now,
    signer: root,
  });
  const childToken = DelegationChain.attenuate(rootToken, {
    agentId: 'agent-child',
    scopes: ['read_file'],
    ttlSeconds: 30,
    now,
    parentSigner: root,
    childSigner: child,
  });

  const principalTampered = { ...childToken, principal: 'user:evil' };
  const principalVerdict = DelegationChain.verifyChain(
    [rootToken, principalTampered],
    [root, child],
    { now },
  );
  assert.ok(principalVerdict.problems.some((problem) => problem.code === 'PRINCIPAL_MISMATCH'));

  const parentTampered = { ...childToken, parentTokenHash: 'f'.repeat(64) };
  const parentVerdict = DelegationChain.verifyChain([rootToken, parentTampered], [root, child], {
    now,
  });
  assert.ok(parentVerdict.problems.some((problem) => problem.code === 'PARENT_HASH_MISMATCH'));

  const wrongSigner = DelegationChain.verify(childToken, grandchild, { now });
  assert.equal(wrongSigner.ok, false);
  assert.ok(wrongSigner.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));

  const expired = DelegationChain.verify(rootToken, root, {
    now: new Date(now.getTime() + 120_000),
  });
  assert.equal(expired.ok, false);
  assert.ok(expired.problems.some((problem) => problem.code === 'EXPIRED'));
});

test('DelegationChain：跨 issuer 信任根 + 吊销表', () => {
  const { root, child } = setup();
  const rootToken = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-root',
    scopes: ['read_file'],
    maxDepth: 3,
    ttlSeconds: 300,
    now,
    signer: root,
  });
  const trust = {
    verifierFor: (kid: string) =>
      kid === 'agent-root' ? root : kid === 'agent-child' ? child : undefined,
  };
  const childToken = DelegationChain.attenuate(rootToken, {
    agentId: 'agent-child',
    scopes: ['read_file'],
    ttlSeconds: 100,
    now: new Date(now.getTime() + 1000),
    parentTrust: trust,
    childSigner: child,
  });
  const verdict = DelegationChain.verifyChainWithTrust([rootToken, childToken], trust, {
    now: new Date(now.getTime() + 2000),
  });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));

  const unknown = DelegationChain.verifyWithTrust(rootToken, { verifierFor: () => undefined }, { now });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.problems.some((problem) => problem.code === 'UNTRUSTED_ISSUER'));

  const revoked = DelegationChain.verifyWithTrust(rootToken, trust, {
    now,
    revocations: { isRevoked: (tokenId: string) => tokenId === rootToken.tokenId },
  });
  assert.equal(revoked.ok, false);
  assert.ok(revoked.problems.some((problem) => problem.code === 'REVOKED'));
});

test('StepDelegationGate：共享预算计数器（父/子复用同一对象）', () => {
  const { root } = setup();
  const token = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-root',
    scopes: ['read_file'],
    maxCalls: 1,
    ttlSeconds: 300,
    now: new Date(),
    signer: root,
  });
  const usage = { used: 0, maxCalls: 1 };
  assert.equal(StepDelegationGate.denialOf(token, 'read_file', root, usage), undefined);
  assert.equal(usage.used, 1);
  assert.equal(StepDelegationGate.denialOf(token, 'read_file', root, usage), 'tool.delegation.exhausted');
});
