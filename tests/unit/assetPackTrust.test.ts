/** 资产包发布者锚定（2026-11-07 审计 P1-4 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AssetPackCodec } from '../../src/kernel/asset/assetPackCodec.ts';
import { Ed25519AgentIdentity } from '../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';

const manifestFor = (identity: Ed25519AgentIdentity) => ({
  format: 'attestkern-asset-pack' as const,
  version: 1 as const,
  name: 'pack',
  publisher: { runtimeId: identity.runtimeId(), publicKeySsh: identity.publicKeySsh() },
  issuedAt: '2026-11-07T00:00:00.000Z',
  assets: [{ schemaKind: 'demo-op', name: 'op', asset: { name: 'op' } }],
});

test('自签包：验签通过但 anchored=false（完整性 ≠ 来源）', () => {
  const publisher = new Ed25519AgentIdentity();
  const signed = AssetPackCodec.sign(manifestFor(publisher), publisher);
  const verdict = AssetPackCodec.verify(signed);
  assert.equal(verdict.ok, true);
  if (verdict.ok) {
    assert.equal(verdict.anchored, false, '没有外部信任根就只能是自签');
  }
});

test('信任根命中 ⇒ anchored=true；公钥不符 / 未登记 ⇒ 拒', () => {
  const publisher = new Ed25519AgentIdentity();
  const other = new Ed25519AgentIdentity();
  const signed = AssetPackCodec.sign(manifestFor(publisher), publisher);

  const anchored = AssetPackCodec.verify(signed, {
    [publisher.runtimeId()]: publisher.publicKeySsh(),
  });
  assert.equal(anchored.ok, true);
  if (anchored.ok) assert.equal(anchored.anchored, true);

  const mismatched = AssetPackCodec.verify(signed, {
    [publisher.runtimeId()]: other.publicKeySsh(),
  });
  assert.equal(mismatched.ok, false);
  if (!mismatched.ok) assert.match(mismatched.reason, /publisher-key-mismatch/u);

  const unknown = AssetPackCodec.verify(signed, {});
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.match(unknown.reason, /untrusted-publisher/u);
});

test('信任根锚定后篡改正文仍被拒（签名覆盖正文）', () => {
  const publisher = new Ed25519AgentIdentity();
  const signed = AssetPackCodec.sign(manifestFor(publisher), publisher);
  const tampered = { ...signed, name: 'evil-pack' };
  const verdict = AssetPackCodec.verify(tampered, {
    [publisher.runtimeId()]: publisher.publicKeySsh(),
  });
  assert.equal(verdict.ok, false);
});

test('CR2 M16：原型链键不得被当成信任根（runtimeId="constructor"）', () => {
  const publisher = new Ed25519AgentIdentity();
  const manifest = {
    ...manifestFor(publisher),
    publisher: { runtimeId: 'constructor', publicKeySsh: publisher.publicKeySsh() },
  };
  const signed = AssetPackCodec.sign(manifest, publisher);
  const verdict = AssetPackCodec.verify(signed, {} as Record<string, string>);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.match(verdict.reason, /untrusted-publisher/u);
});
