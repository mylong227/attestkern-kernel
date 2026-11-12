/**
 * 委托链升级边界负测试（M54 深度测试装置）：
 * `SCOPE_ESCALATION` / `DEPTH_EXCEEDED` / `EXPIRY_ESCALATION` / `CALL_BUDGET_ESCALATION`
 * 此前零断言——删掉对应检查测试仍绿。本文件把四个 fail-closed 边界钉死。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { DelegationChain } from '../../src/receipts.ts';
import { Ed25519AgentIdentity } from '../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';

const now = new Date('2026-11-13T00:00:00.000Z');

const setup = () => {
  const root = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-root' });
  const child = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-child' });
  return { root, child };
};

test('SCOPE_ESCALATION：子 scope 超出父 scope 集 ⇒ 抛错（删检查必红）', () => {
  const { root, child } = setup();
  const rootToken = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-root',
    scopes: ['read_*'],
    maxDepth: 3,
    now,
    signer: root,
  });
  assert.throws(
    () =>
      DelegationChain.attenuate(rootToken, {
        agentId: 'agent-child',
        scopes: ['read_*', 'write_file'],
        ttlSeconds: 100,
        now,
        parentSigner: root,
        childSigner: child,
      }),
    /DELEGATION_SCOPE_ESCALATION/,
  );
});

test('DEPTH_EXCEEDED：衰减超过 maxDepth ⇒ 抛错', () => {
  const { root, child } = setup();
  // maxDepth=1：根是 depth 0，子是 depth 1 —— 已到底，不能再衰减。
  const rootToken = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-root',
    scopes: ['read_*'],
    maxDepth: 1,
    now,
    signer: root,
  });
  const childToken = DelegationChain.attenuate(rootToken, {
    agentId: 'agent-child',
    scopes: ['read_*'],
    ttlSeconds: 100,
    now,
    parentSigner: root,
    childSigner: child,
  });
  assert.equal(childToken.depth, 1);
  assert.throws(
    () =>
      DelegationChain.attenuate(childToken, {
        agentId: 'agent-child',
        scopes: ['read_*'],
        ttlSeconds: 50,
        now,
        parentSigner: child,
        childSigner: child,
      }),
    /DELEGATION_DEPTH_EXCEEDED/,
  );
});

test('EXPIRY_ESCALATION：子有效期超过父 ⇒ 抛错', () => {
  const { root, child } = setup();
  const rootToken = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-root',
    scopes: ['read_*'],
    maxDepth: 3,
    ttlSeconds: 300,
    now,
    signer: root,
  });
  assert.throws(
    () =>
      DelegationChain.attenuate(rootToken, {
        agentId: 'agent-child',
        scopes: ['read_*'],
        ttlSeconds: 600, // 父 300s：子超出。
        now,
        parentSigner: root,
        childSigner: child,
      }),
    /DELEGATION_EXPIRY_ESCALATION/,
  );
});

test('CALL_BUDGET_ESCALATION：子调用预算超过父 ⇒ 抛错', () => {
  const { root, child } = setup();
  const rootToken = DelegationChain.issueRoot({
    principal: 'user:alice',
    agentId: 'agent-root',
    scopes: ['read_*'],
    maxDepth: 3,
    maxCalls: 5,
    now,
    signer: root,
  });
  assert.throws(
    () =>
      DelegationChain.attenuate(rootToken, {
        agentId: 'agent-child',
        scopes: ['read_*'],
        maxCalls: 10, // 父 5：子超出。
        ttlSeconds: 100,
        now,
        parentSigner: root,
        childSigner: child,
      }),
    /DELEGATION_CALL_BUDGET_ESCALATION/,
  );
  // 对照：不超父预算的衰减正常。
  const okChild = DelegationChain.attenuate(rootToken, {
    agentId: 'agent-child',
    scopes: ['read_*'],
    maxCalls: 5,
    ttlSeconds: 100,
    now,
    parentSigner: root,
    childSigner: child,
  });
  assert.equal(okChild.authority.maxCalls, 5);
});
