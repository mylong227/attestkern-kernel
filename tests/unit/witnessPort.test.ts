import assert from 'node:assert/strict';
import { test } from 'vitest';
import { HmacWitness } from '../../src/kernel/receipts/witness/hmacWitness.ts';
import { WitnessQuorumVerifier } from '../../src/kernel/receipts/witness/witnessQuorumVerifier.ts';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

test('HmacWitness：签发与离线复核一致，篡改摘要/证明/身份均拒绝', async () => {
  const witness = new HmacWitness('w1', 'secret-1', () => '2026-12-15T00:00:00Z');
  const [attestation] = await witness.attest(HASH_A);
  assert.ok(attestation);
  assert.equal(attestation.attestedAt, '2026-12-15T00:00:00Z');
  assert.equal(witness.verify(attestation), true);
  assert.equal(witness.verify({ ...attestation, summaryHash: HASH_B }), false);
  assert.equal(witness.verify({ ...attestation, proof: '0'.repeat(64) }), false);
  assert.equal(witness.verify({ ...attestation, witnessId: 'w2' }), false);
  assert.deepEqual(await new HmacWitness('w', '').attest(HASH_A), []);
  assert.deepEqual(await witness.attest('not-a-hash'), []);
});

test('WitnessQuorumVerifier：三档复核与 quorum 边界', async () => {
  const w1 = new HmacWitness('w1', 's1');
  const w2 = new HmacWitness('w2', 's2');
  const a1 = (await w1.attest(HASH_A))[0]!;
  const a2 = (await w2.attest(HASH_A))[0]!;

  const singleWitness = new WitnessQuorumVerifier([w1, w2], 2);
  assert.equal(singleWitness.verify(HASH_A, [a1]).tier, 'anchored');
  const quorum = singleWitness.verify(HASH_A, [a1, a2]);
  assert.equal(quorum.tier, 'witnessed');
  assert.equal(quorum.validAttestations, 2);
  assert.equal(singleWitness.verify(HASH_A, []).tier, 'self-consistent');

  const noMatch = singleWitness.verify(HASH_B, [a1]);
  assert.equal(noMatch.tier, 'self-consistent');
  assert.ok(noMatch.reasons.length > 0);

  const anchoredOnly = new WitnessQuorumVerifier([], 1, true);
  assert.equal(anchoredOnly.verify(HASH_A, []).tier, 'anchored');
});
