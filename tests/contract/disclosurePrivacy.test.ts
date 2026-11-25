import assert from 'node:assert/strict';
import { test } from 'vitest';
import { JoseReceiptSigner, ReceiptChain, type SessionEvent } from '../../src/index.ts';
import { DisclosurePacks } from '../../src/receipts.ts';

test('mixed-session receipts disclose only the selected session and verify with a trust root', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'privacy' });
  const chain = new ReceiptChain({ issuerId: 'privacy-issuer', signer });
  for (const sessionId of ['other', 'selected', 'other', 'selected']) {
    await chain.append({
      sessionId, action: { kind: 'tool_call', toolName: 'read_file', argsDigest: sessionId, ok: true },
    });
  }
  const events: readonly SessionEvent[] = [{
    id: 'selected-event', type: 'user', sessionId: 'selected',
    timestamp: '2026-11-25T00:00:00Z', seq: 1, payload: { text: 'selected' },
  }];
  const pack = DisclosurePacks.build({ runs: [{ events, indices: [0] }], receipts: chain.export() });
  assert.equal(pack.receipts, undefined);
  const proofs = pack.sessions[0]!.receiptDisclosures!;
  assert.equal(proofs.length, 2);
  assert.ok(proofs.every((item) => item.receipt.payload.sessionId === 'selected'));
  assert.ok(!JSON.stringify(pack).includes('"sessionId":"other"'));
  const trustStore = { privacy: signer.publicSpki() };
  const signed = await DisclosurePacks.sign(pack, signer);
  const verdict = DisclosurePacks.verify(signed, { trustStore });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.signatureChecked, true);
  const poisoned = structuredClone(pack);
  const proof = poisoned.sessions[0]!.receiptDisclosures![0]!;
  const badProof = { ...proof, receipt: { ...proof.receipt, payload: {
    ...proof.receipt.payload, sessionId: 'other',
  } } };
  const bad = { ...poisoned, sessions: [{ ...poisoned.sessions[0]!, receiptDisclosures: [badProof] }] };
  assert.equal(DisclosurePacks.verify(bad).ok, false);
});
