import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signSync, verify as verifySync } from 'node:crypto';
import { test } from 'vitest';

import { EvidenceAnchoring } from '../../src/kernel/receipts/evidence/evidenceAnchoring.ts';
import { EvidenceEnvelopeBuilder } from '../../src/kernel/receipts/evidence/evidenceEnvelopeBuilder.ts';
import { EvidenceVerifier } from '../../src/kernel/receipts/evidence/evidenceVerifier.ts';

const PAYLOAD_TYPE = 'application/vnd.in-toto+json' as const;
const pair = generateKeyPairSync('ed25519');
const statement = {
  _type: 'https://in-toto.io/Statement/v1' as const,
  subject: [{ name: 'artifact', digest: { sha256: 'a'.repeat(64) } }],
  predicateType: 'https://attestkern.dev/evidence/anchor-test/v1',
  predicate: { ok: true },
};
const verify = (signerId: string, bytes: Uint8Array, signature: Uint8Array): boolean =>
  signerId === 'boundary-signer' && verifySync(null, bytes, pair.publicKey, signature);
const anchor = { kind: 'rekor' as const, value: 'proof-1', anchoredAt: '2026-12-16T00:00:00Z' };

test('EvidenceEnvelopeBuilder.sealWithSigner：边界外异步签名不接触私钥且同样强制 64 字节', async () => {
  const signer = {
    signerId: 'boundary-signer',
    sign: async (bytes: Uint8Array): Promise<Uint8Array> => signSync(null, bytes, pair.privateKey),
  };
  const envelope = await EvidenceEnvelopeBuilder.sealWithSigner({
    statement, payloadType: PAYLOAD_TYPE, anchors: [anchor],
  }, signer);
  assert.ok(envelope);
  assert.equal(envelope.signerId, 'boundary-signer');
  assert.equal(EvidenceVerifier.verify(envelope, verify, { requireAnchor: true, trustedSigners: ['boundary-signer'] }, () => true).valid, true);
  assert.equal(await EvidenceEnvelopeBuilder.sealWithSigner({ statement, payloadType: PAYLOAD_TYPE }, {
    signerId: 'boundary-signer', sign: async () => new Uint8Array(63),
  }), null);
  assert.equal(await EvidenceEnvelopeBuilder.sealWithSigner({ statement, payloadType: PAYLOAD_TYPE }, {
    signerId: 'boundary-signer', sign: async () => { throw new Error('hsm down'); },
  }), null);
  assert.equal(await EvidenceEnvelopeBuilder.sealWithSigner({ statement, payloadType: PAYLOAD_TYPE }, {
    signerId: ' ', sign: async () => signSync(null, new Uint8Array(), pair.privateKey),
  }), null);
});

test('EvidenceAnchoring：批量合并合法锚、拒绝未知/坏时间 receipt、端口失败不阻断', async () => {
  const signer = {
    signerId: 'boundary-signer',
    sign: (bytes: Uint8Array): Uint8Array => signSync(null, bytes, pair.privateKey),
  };
  const first = await EvidenceEnvelopeBuilder.sealWithSigner({ statement, payloadType: PAYLOAD_TYPE }, signer);
  const second = await EvidenceEnvelopeBuilder.sealWithSigner({
    statement: { ...statement, predicate: { ok: false } }, payloadType: PAYLOAD_TYPE,
  }, signer);
  assert.ok(first);
  assert.ok(second);
  const requested: string[][] = [];
  const result = await EvidenceAnchoring.attach({
    anchor: async (hashes) => {
      requested.push([...hashes]);
      return [
        { payloadHash: first.payloadHash, anchors: [anchor, anchor] },
        { payloadHash: 'f'.repeat(64), anchors: [anchor] },
        { payloadHash: second.payloadHash, anchors: [{ ...anchor, anchoredAt: 'bad-date' }] },
      ];
    },
  }, [first, second]);
  assert.deepEqual(requested, [[first.payloadHash, second.payloadHash]]);
  assert.equal(result.envelopes[0]?.anchors.length, 1, '重复锚必须去重');
  assert.equal(result.envelopes[1]?.anchors.length, 0);
  assert.deepEqual(result.anchoredPayloadHashes, [first.payloadHash]);
  assert.deepEqual(result.unanchoredPayloadHashes, [second.payloadHash]);
  assert.equal(result.rejectedReceipts, 2);
  assert.deepEqual(result.problems, ['ANCHOR_RECEIPT_REJECTED']);
  assert.equal(first.anchors.length, 0, 'attach 不得原地修改输入信封');
  assert.equal(EvidenceVerifier.verify(
    result.envelopes[0]!,
    verify,
    { requireAnchor: true, trustedSigners: ['boundary-signer'] },
    (candidate, hash) => candidate.value === 'proof-1' && hash === first.payloadHash,
  ).valid, true);

  const unavailable = await EvidenceAnchoring.attach({
    anchor: async () => { throw new Error('network down'); },
  }, [first, second]);
  assert.deepEqual(unavailable.envelopes, [first, second]);
  assert.equal(unavailable.envelopes[0], first, '端口失败返回原信封引用，不制造伪锚');
  assert.deepEqual(unavailable.unanchoredPayloadHashes, [first.payloadHash, second.payloadHash]);
  assert.deepEqual(unavailable.problems, ['ANCHOR_PORT_FAILED']);

  const malformed = await EvidenceAnchoring.attach({
    anchor: async () => null as never,
  }, [first]);
  assert.deepEqual(malformed.problems, ['ANCHOR_PORT_MALFORMED']);
  assert.equal(malformed.rejectedReceipts, 1);

  const malformedEnvelopes = await EvidenceAnchoring.attach({
    anchor: async () => [],
  }, [null as never]);
  assert.deepEqual(malformedEnvelopes.problems, ['INVALID_ENVELOPES']);
  assert.deepEqual(malformedEnvelopes.envelopes, []);

  const badHash = await EvidenceAnchoring.attach({
    anchor: async () => [],
  }, [{ ...first, payloadHash: 'not-a-hash' }]);
  assert.deepEqual(badHash.problems, ['INVALID_ENVELOPES']);
});
