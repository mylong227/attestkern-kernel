/**
 * cov-200b / identity 残余缺口：无参身份物料生成 + 公钥被外部破坏时 verify 的 fail-closed 兜底。
 */
import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { test, vi } from 'vitest';

vi.mock('node:crypto', async importOriginal => {
  const real = await importOriginal<typeof import('node:crypto')>();
  return { ...real, verify: vi.fn(real.verify) };
});

import { Ed25519AgentIdentity } from '../../../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';

test('Ed25519AgentIdentity：无参生成物料自动分配 identity id', () => {
  const material = Ed25519AgentIdentity.generateAgentKeyMaterial();
  assert.match(material.agentRuntimeId, /^attestkern-[0-9a-f]+$/u);
  assert.match(material.publicKeySsh, /^ssh-ed25519 /u);
  assert.ok(material.privateKeyPkcs8Base64.length > 0);
});

test('Ed25519AgentIdentity：验签器报错时拒绝，正常验签不受影响', () => {
  const identity = new Ed25519AgentIdentity({ agentRuntimeId: 'attestkern-test' });
  const signature = identity.sign('payload');
  vi.mocked(verify).mockImplementationOnce(() => { throw new Error('验签器不可用'); });
  assert.equal(identity.verify('payload', signature), false);
  assert.equal(identity.verify('payload', signature), true);
});
