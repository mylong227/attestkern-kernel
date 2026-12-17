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

  const counting = new HmacWitness('w-count', 'secret-count', () => '2026-12-15T00:00:00Z', () => 42);
  const [counted] = await counting.attest(HASH_A);
  assert.equal(counted?.committedCount, 42);
  assert.equal(counting.verify(counted!), true);
  assert.equal(counting.verify({ ...counted!, committedCount: 41 }), false, 'committedCount 必须进入见证签名');
  for (const committedCount of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const invalid = new HmacWitness('w-count', 'secret-count', undefined, () => committedCount);
    const [proof] = await invalid.attest(HASH_A);
    assert.ok(proof);
    assert.equal(Object.hasOwn(proof, 'committedCount'), false);
    assert.equal(invalid.verify({ ...proof, committedCount }), false);
  }
  assert.equal(witness.verify({ ...attestation, proof: 'invalid' }), false);
  assert.equal(witness.verify({ ...attestation, summaryHash: 'invalid' }), false);
  assert.equal(new HmacWitness('w1', '').verify(attestation), false);
});

test('WitnessQuorumVerifier：三档复核与 quorum 边界', async () => {
  const w1 = new HmacWitness('w1', 's1');
  const w2 = new HmacWitness('w2', 's2');
  const a1 = (await w1.attest(HASH_A))[0]!;
  const a2 = (await w2.attest(HASH_A))[0]!;

  const singleWitness = new WitnessQuorumVerifier([w1, w2], { quorum: 2, faulty: 0, profile: 'balanced' });
  assert.equal(singleWitness.verify(HASH_A, [a1]).tier, 'anchored');
  const quorum = singleWitness.verify(HASH_A, [a1, a2]);
  assert.equal(quorum.tier, 'witnessed');
  assert.equal(quorum.thresholdSafe, true);
  assert.equal(quorum.totalWitnesses, 2);
  assert.equal(quorum.faultTolerance, 0);
  assert.equal(quorum.validAttestations, 2);
  assert.equal(singleWitness.verify(HASH_A, []).tier, 'self-consistent');

  const noMatch = singleWitness.verify(HASH_B, [a1]);
  assert.equal(noMatch.tier, 'self-consistent');
  assert.ok(noMatch.reasons.length > 0);

  const anchoredOnly = new WitnessQuorumVerifier([], { quorum: 1, anchored: true });
  assert.equal(anchoredOnly.verify(HASH_A, []).tier, 'anchored');
});

test('WitnessQuorumVerifier：默认 strict 封顶；balanced 可保留 witnessed 并标注缺锚', async () => {
  const w1 = new HmacWitness('w1', 's1');
  const w2 = new HmacWitness('w2', 's2');
  const [a1] = await w1.attest(HASH_A);
  const [a2] = await w2.attest(HASH_A);
  assert.ok(a1);
  assert.ok(a2);
  const strict = new WitnessQuorumVerifier([w1, w2], { quorum: 2, faulty: 0 }).verify(HASH_A, [a1, a2]);
  assert.equal(strict.tier, 'anchored');
  assert.equal(strict.profile, 'strict');
  assert.ok(strict.reasons.includes('STRICT_REQUIRES_EXTERNAL_ANCHOR'));
  const balanced = new WitnessQuorumVerifier([w1, w2], { quorum: 2, faulty: 0, profile: 'balanced' })
    .verify(HASH_A, [a1, a2]);
  assert.equal(balanced.tier, 'witnessed');
  assert.ok(balanced.reasons.includes('BALANCED_WITNESS_WITHOUT_EXTERNAL_ANCHOR'));
});

test('WitnessQuorumVerifier：mirror 必须在每个 quorum，committed count 低于检查点视为截尾', async () => {
  const mirror = new HmacWitness('mirror', 'sm', undefined, () => 100);
  const peer = new HmacWitness('peer', 'sp', undefined, () => 100);
  const [am] = await mirror.attest(HASH_A);
  const [ap] = await peer.attest(HASH_A);
  assert.ok(am);
  assert.ok(ap);
  const base = { quorum: 2, faulty: 0, anchored: true, expectedCommittedCount: 100 } as const;
  const good = new WitnessQuorumVerifier([mirror, peer], { ...base, mirrorWitnessId: 'mirror' })
    .verify(HASH_A, [am, ap]);
  assert.equal(good.tier, 'witnessed');
  assert.equal(good.mirrorSatisfied, true);
  assert.equal(good.committedCountVerified, true);
  assert.equal(good.committedCount, 100);
  const noMirror = new WitnessQuorumVerifier([mirror, peer], { ...base, mirrorWitnessId: 'mirror' })
    .verify(HASH_A, [ap, am, { ...ap, witnessId: 'peer' }]);
  assert.equal(noMirror.mirrorSatisfied, true);
  const missingMirror = new WitnessQuorumVerifier([mirror, peer], {
    ...base,
    quorum: 1,
    mirrorWitnessId: 'mirror',
  }).verify(HASH_A, [ap]);
  assert.equal(missingMirror.mirrorSatisfied, false);
  assert.ok(missingMirror.reasons.includes('MIRROR_WITNESS_MISSING'));

  const stale = new HmacWitness('stale', 'ss', undefined, () => 99);
  const [ast] = await stale.attest(HASH_A);
  assert.ok(ast);
  const truncated = new WitnessQuorumVerifier([mirror, stale], base).verify(HASH_A, [am, ast]);
  assert.equal(truncated.committedCountVerified, false);
  assert.ok(truncated.reasons.includes('COMMITTED_COUNT_TRUNCATED'));
  assert.notEqual(truncated.tier, 'witnessed');
  const agreed = new WitnessQuorumVerifier([mirror, peer], { anchored: true }).verify(HASH_A, [am, ap]);
  assert.equal(agreed.tier, 'witnessed');
  assert.equal(agreed.committedCount, 100);
  const disagreed = new WitnessQuorumVerifier([mirror, stale]).verify(HASH_A, [am, ast]);
  assert.ok(disagreed.reasons.includes('COMMITTED_COUNT_MISMATCH'));
  assert.equal(disagreed.committedCount, 99);
  assert.equal(disagreed.committedCountVerified, false);
  const legacy = new HmacWitness('legacy', 'sl');
  const [old] = await legacy.attest(HASH_A);
  assert.ok(old);
  const partial = new WitnessQuorumVerifier([mirror, legacy]).verify(HASH_A, [am, old]);
  assert.ok(partial.reasons.includes('COMMITTED_COUNT_MISSING'));
  assert.equal(partial.committedCountVerified, false);
  const missing = new WitnessQuorumVerifier([legacy], { quorum: 1, expectedCommittedCount: 0 })
    .verify(HASH_A, [old]);
  assert.ok(missing.reasons.includes('COMMITTED_COUNT_MISSING'));
  assert.equal(missing.committedCount, undefined);
  assert.equal(missing.committedCountVerified, false);
});

test('见证复核在计数、配置或见证者不合法时拒绝升级', async () => {
  const witness = new HmacWitness('peer', 'sp');
  const [proof] = await witness.attest(HASH_A);
  assert.ok(proof);
  const verifier = new WitnessQuorumVerifier([witness], { quorum: 1, anchored: true });
  for (const committedCount of [-1, Number.MAX_SAFE_INTEGER + 1]) {
    const verdict = verifier.verify(HASH_A, [{ ...proof, committedCount }]);
    assert.ok(verdict.reasons.includes('committedCount 非法：peer'));
    assert.equal(verdict.validAttestations, 0);
  }
  assert.equal(verifier.verify(HASH_A, [{ ...proof, witnessId: 'unknown' }]).validAttestations, 0);
  const badOptions = new WitnessQuorumVerifier([witness], { quorum: '1', faulty: '0', mirrorWitnessId: ' ' } as never);
  assert.ok(badOptions.verify(HASH_A, [proof]).reasons.includes('INVALID_OPTIONS'));
  assert.equal(new WitnessQuorumVerifier(null as never).verify(HASH_A, [proof]).thresholdSafe, false);
  const invalid = new WitnessQuorumVerifier([new HmacWitness(' ', 's'), {} as never]);
  assert.ok(invalid.verify(HASH_A, []).reasons.includes('INVALID_WITNESS'));
});

test('WitnessQuorumVerifier：2k-n>f 不成立不得升 witnessed，异常/重复 id 均 fail-closed', async () => {
  const w1 = new HmacWitness('w1', 's1');
  const w2 = new HmacWitness('w2', 's2');
  const [a1] = await w1.attest(HASH_A);
  const [a2] = await w2.attest(HASH_A);
  assert.ok(a1);
  assert.ok(a2);

  const unsafe = new WitnessQuorumVerifier([w1, w2], { quorum: 1, faulty: 0 });
  const unsafeVerdict = unsafe.verify(HASH_A, [a1, a2]);
  assert.equal(unsafeVerdict.thresholdSafe, false);
  assert.equal(unsafeVerdict.tier, 'anchored');
  assert.ok(unsafeVerdict.reasons.includes('QUORUM_THRESHOLD_UNSAFE'));

  const duplicate = new WitnessQuorumVerifier([w1, w1, w2], { quorum: 2 });
  const duplicateVerdict = duplicate.verify(HASH_A, [a1, a2]);
  assert.equal(duplicateVerdict.thresholdSafe, false);
  assert.ok(duplicateVerdict.reasons.includes('DUPLICATE_WITNESS_ID'));

  const throwing = {
    witnessId: 'boom',
    attest: async () => [],
    verify: (): boolean => { throw new Error('witness crashed'); },
  };
  const crashVerdict = new WitnessQuorumVerifier([throwing], { quorum: 1 }).verify(HASH_A, [{
    witnessId: 'boom', summaryHash: HASH_A, proof: 'p', attestedAt: '2026-12-16T00:00:00Z',
  }]);
  assert.equal(crashVerdict.tier, 'self-consistent');
  assert.ok(crashVerdict.reasons.some((reason) => reason.includes('证明无效')));

  const badDate = new WitnessQuorumVerifier([w1, w2], { quorum: 2 }).verify(HASH_A, [
    { ...a1, attestedAt: 'not-a-time' },
    a2,
  ]);
  assert.equal(badDate.tier, 'anchored');
  assert.ok(badDate.reasons.some((reason) => reason.includes('见证时间无效')));

  const malformedWitness = new WitnessQuorumVerifier([null as never], { quorum: 1 });
  const malformedVerdict = malformedWitness.verify(HASH_A, [null as never]);
  assert.equal(malformedVerdict.tier, 'self-consistent');
  assert.ok(malformedVerdict.reasons.includes('INVALID_WITNESS'));
  assert.ok(malformedVerdict.reasons.includes('INVALID_ATTESTATION'));

  const malformedAttestations = new WitnessQuorumVerifier([w1], { quorum: 1 })
    .verify(HASH_A, null as never);
  assert.equal(malformedAttestations.tier, 'self-consistent');
  assert.ok(malformedAttestations.reasons.includes('INVALID_ATTESTATIONS'));

  const malformedOptions = new WitnessQuorumVerifier([w1], null as never)
    .verify(HASH_A, [a1]);
  assert.equal(malformedOptions.thresholdSafe, false);

  const badSummary = new WitnessQuorumVerifier([w1], { quorum: 1 }).verify('not-a-hash', [a1]);
  assert.equal(badSummary.tier, 'self-consistent');
  assert.ok(badSummary.reasons.includes('INVALID_SUMMARY_HASH'));
});

test('每名见证只计一次，重复证明不补缺口，计数冲突和非法检查点拒绝通过', async () => {
  let count = 8;
  const a = new HmacWitness('a', 'sa', undefined, () => count);
  const b = new HmacWitness('b', 'sb');
  const c = new HmacWitness('c', 'sc', undefined, () => 8);
  const [aa] = await a.attest(HASH_A);
  const [bb] = await b.attest(HASH_A);
  const [cc] = await c.attest(HASH_A);
  assert.ok(aa && bb && cc);
  const config = { anchored: true, quorum: 2, expectedCommittedCount: 8 };
  const partial = new WitnessQuorumVerifier([a, b], config);
  assert.equal(partial.verify(HASH_A, [aa, aa, bb]).committedCountVerified, false);
  const full = new WitnessQuorumVerifier([a, c], config);
  assert.deepEqual(full.verify(HASH_A, [aa, aa, cc]), full.verify(HASH_A, [aa, cc]));
  assert.equal(full.verify(HASH_A, []).committedCountVerified, false);
  for (const expectedCommittedCount of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const invalid = new WitnessQuorumVerifier([a, c], { ...config, expectedCommittedCount });
    assert.equal(invalid.verify(HASH_A, [aa, cc]).committedCountVerified, false);
  }
  count = 9;
  const [conflict] = await a.attest(HASH_A);
  assert.ok(conflict);
  const verdict = full.verify(HASH_A, [aa, conflict, cc]);
  assert.equal(verdict.validAttestations, 1);
  assert.equal(verdict.committedCountVerified, false);
});
