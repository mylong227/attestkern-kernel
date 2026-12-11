/**
 * cov-200b / identity 残余缺口：无参身份物料生成 + 公钥被外部破坏时 verify 的 fail-closed 兜底。
 */
import assert from 'node:assert/strict';
import { createSecretKey } from 'node:crypto';
import { test } from 'vitest';

import { Ed25519AgentIdentity } from '../../../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';

test('Ed25519AgentIdentity：无参生成物料自动分配 identity id', () => {
  const material = Ed25519AgentIdentity.generateAgentKeyMaterial();
  assert.match(material.agentRuntimeId, /^attestkern-[0-9a-f]+$/u);
  assert.match(material.publicKeySsh, /^ssh-ed25519 /u);
  assert.ok(material.privateKeyPkcs8Base64.length > 0);
});

test('Ed25519AgentIdentity：公钥被替换为不可验证对象时 verify 返回 false', () => {
  const identity = new Ed25519AgentIdentity({ agentRuntimeId: 'attestkern-test' });
  // 防御分支：正常构造出的公钥恒可用；此处破坏内部公钥以取证 catch 的 fail-closed 语义。
  (identity as unknown as { publicKey: unknown }).publicKey = createSecretKey(Buffer.alloc(32));
  assert.equal(identity.verify('payload', Buffer.alloc(64).toString('base64')), false);
});
