import type { ReceiptTrustTier } from '../../../contracts/ports/receipts/receiptTrustTier.ts';
import type { WitnessAttestation } from '../../../contracts/ports/receipts/witnessAttestation.ts';
import type { WitnessProfile } from '../../../contracts/ports/receipts/witnessProfile.ts';
import type { WitnessQuorumOptions } from '../../../contracts/ports/receipts/witnessQuorumOptions.ts';
import type { WitnessVerdict } from '../../../contracts/ports/receipts/witnessVerdict.ts';
import type { WitnessPort } from '../../../contracts/ports/receipts/witnessPort.ts';
import { Shape } from '../../util/shapeGuard/shape.ts';
import { WitnessProfilePolicy } from './witnessProfilePolicy.ts';
import { WitnessThreshold } from './witnessThreshold.ts';

/** 见证 quorum 复核器：区分内部一致、锚定与多方见证三档。 */
export class WitnessQuorumVerifier {
  private static readonly HASH_SHAPE = Shape.matching(/^[a-f0-9]{64}$/u);
  private static readonly OPTIONS_SHAPE = Shape.objectOf({
    quorum: Shape.optional(Shape.isNumber),
    faulty: Shape.optional(Shape.isNumber),
    anchored: Shape.optional(Shape.isBoolean),
    profile: Shape.optional(Shape.literal('strict', 'balanced')),
    mirrorWitnessId: Shape.optional(Shape.matching(/\S/u)),
    expectedCommittedCount: Shape.optional(Shape.isInteger),
  });
  private static readonly ATTESTATION_SHAPE = Shape.objectOf({
    witnessId: Shape.matching(/\S/u),
    summaryHash: WitnessQuorumVerifier.HASH_SHAPE,
    proof: Shape.matching(/\S/u),
    attestedAt: Shape.isString,
    logIndex: Shape.optional(Shape.isNumber),
    committedCount: Shape.optional(Shape.isInteger),
  });

  private readonly quorum: number;
  private readonly faulty: number;
  private readonly anchored: boolean;
  private readonly profile: WitnessProfile;
  private readonly mirrorWitnessId: string | undefined;
  private readonly expectedCommittedCount: number | undefined;
  private readonly optionsValid: boolean;

  /**
   * @param witnesses 已信任的见证者（按 id 可解析）。
   * @param options quorum、容错数、外部锚、默认 profile、镜像与 committed count 对账。
   */
  public constructor(
    private readonly witnesses: readonly WitnessPort[],
    options: WitnessQuorumOptions = {},
  ) {
    const source: Readonly<Record<string, unknown>> = Shape.isObject(options) ? options : {};
    this.optionsValid = Shape.isObject(options) && WitnessQuorumVerifier.OPTIONS_SHAPE(options);
    this.quorum = source['quorum'] === undefined
      ? 2
      : typeof source['quorum'] === 'number' ? source['quorum'] : Number.NaN;
    this.faulty = source['faulty'] === undefined
      ? 0
      : typeof source['faulty'] === 'number' ? source['faulty'] : Number.NaN;
    this.anchored = source['anchored'] === true;
    this.profile = source['profile'] === 'balanced' ? 'balanced' : 'strict';
    this.mirrorWitnessId = typeof source['mirrorWitnessId'] === 'string' &&
      source['mirrorWitnessId'].trim() !== '' ? source['mirrorWitnessId'].trim() : undefined;
    this.expectedCommittedCount = typeof source['expectedCommittedCount'] === 'number' &&
      Number.isSafeInteger(source['expectedCommittedCount']) && source['expectedCommittedCount'] >= 0
      ? source['expectedCommittedCount']
      : undefined;
  }

  /** 复核摘要的见证档位；任何证明不通过都不升级。 */
  public verify(summaryHash: string, attestations: readonly WitnessAttestation[]): WitnessVerdict {
    const summaryValid = WitnessQuorumVerifier.HASH_SHAPE(summaryHash);
    const rawWitnesses: unknown = this.witnesses;
    const witnesses: readonly unknown[] = Array.isArray(rawWitnesses) ? rawWitnesses : [];
    const identified = witnesses
      .map((witness) => [WitnessQuorumVerifier.idOf(witness), witness] as const)
      .filter(([id]) => id !== '');
    const byId = new Map(identified);
    const totalWitnesses = byId.size;
    const invalidWitnesses = witnesses.filter((witness) => WitnessQuorumVerifier.idOf(witness) === '').length;
    const duplicateIds = identified.length !== totalWitnesses;
    const thresholdSafe = this.optionsValid && invalidWitnesses === 0 && !duplicateIds &&
      WitnessThreshold.tolerates(totalWitnesses, this.quorum, this.faulty);
    const validIds = new Set<string>();
    const validCounts: number[] = [];
    const reasons: string[] = [];
    if (!summaryValid) reasons.push('INVALID_SUMMARY_HASH');
    if (!this.optionsValid) reasons.push('INVALID_OPTIONS');
    if (invalidWitnesses > 0) reasons.push('INVALID_WITNESS');
    if (duplicateIds) reasons.push('DUPLICATE_WITNESS_ID');
    if (!thresholdSafe) reasons.push('QUORUM_THRESHOLD_UNSAFE');
    const rawAttestations: unknown = attestations;
    const attestationList: readonly unknown[] = Array.isArray(rawAttestations) ? rawAttestations : [];
    if (!Array.isArray(rawAttestations)) reasons.push('INVALID_ATTESTATIONS');
    for (const candidate of attestationList) {
      if (!WitnessQuorumVerifier.ATTESTATION_SHAPE(candidate)) {
        reasons.push('INVALID_ATTESTATION');
        continue;
      }
      const attestation = candidate;
      if (attestation.summaryHash !== summaryHash) {
        reasons.push(`摘要不匹配：${attestation.witnessId}`);
        continue;
      }
      if (!Number.isFinite(Date.parse(attestation.attestedAt))) {
        reasons.push(`见证时间无效：${attestation.witnessId}`);
        continue;
      }
      if (attestation.committedCount !== undefined &&
          (!Number.isSafeInteger(attestation.committedCount) || attestation.committedCount < 0)) {
        reasons.push(`committedCount 非法：${attestation.witnessId}`);
        continue;
      }
      const witness = byId.get(attestation.witnessId);
      let valid = false;
      try {
        valid = witness !== undefined &&
          (witness as WitnessPort).verify(attestation) === true;
      } catch {
        valid = false;
      }
      if (!valid) {
        reasons.push(`证明无效：${attestation.witnessId}`);
        continue;
      }
      validIds.add(attestation.witnessId);
      if (attestation.committedCount !== undefined) validCounts.push(attestation.committedCount);
    }
    const valid = validIds.size;
    const mirrorRequired = this.mirrorWitnessId !== undefined;
    const mirrorSatisfied = !mirrorRequired || validIds.has(this.mirrorWitnessId!);
    if (!mirrorSatisfied) reasons.push('MIRROR_WITNESS_MISSING');
    const committed = WitnessQuorumVerifier.checkCommittedCounts(
      valid,
      validCounts,
      this.expectedCommittedCount,
      reasons,
    );
    const quorumReady = thresholdSafe && mirrorSatisfied && committed.verified &&
      this.quorum >= 1 && valid >= this.quorum;
    let candidate: ReceiptTrustTier = 'self-consistent';
    if (quorumReady) candidate = 'witnessed';
    else if (this.anchored || valid > 0) candidate = 'anchored';
    const sealed = WitnessProfilePolicy.seal({
      candidate,
      profile: this.profile,
      hasExternalAnchor: this.anchored,
      quorumSafe: thresholdSafe && mirrorSatisfied && committed.verified,
    });
    reasons.push(...sealed.reasons);
    return {
      tier: sealed.tier,
      totalWitnesses,
      requiredQuorum: this.quorum,
      faultTolerance: this.faulty,
      thresholdSafe,
      validAttestations: valid,
      profile: sealed.profile,
      mirrorRequired,
      mirrorSatisfied,
      committedCountVerified: committed.verified,
      ...(committed.minimum !== undefined ? { committedCount: committed.minimum } : {}),
      reasons,
    };
  }

  /** committed count 对账：要求每份有效证明都有计数，且不低于可信检查点。 */
  private static checkCommittedCounts(
    validAttestations: number,
    counts: readonly number[],
    expected: number | undefined,
    reasons: string[],
  ): { readonly verified: boolean; readonly minimum?: number } {
    if (validAttestations === 0) return { verified: true };
    const minimum = counts.length === 0 ? undefined : Math.min(...counts);
    if (expected !== undefined) {
      let verified = true;
      if (counts.length !== validAttestations) {
        reasons.push('COMMITTED_COUNT_MISSING');
        verified = false;
      }
      if (counts.some((count) => count < expected)) {
        reasons.push('COMMITTED_COUNT_TRUNCATED');
        verified = false;
      }
      return { verified, ...(minimum !== undefined ? { minimum } : {}) };
    }
    if (counts.length === 0) return { verified: true };
    if (counts.length !== validAttestations) {
      reasons.push('COMMITTED_COUNT_MISSING');
      return { verified: false, ...(minimum !== undefined ? { minimum } : {}) };
    }
    if (counts.some((count) => count !== counts[0])) {
      reasons.push('COMMITTED_COUNT_MISMATCH');
      return { verified: false, ...(minimum !== undefined ? { minimum } : {}) };
    }
    return { verified: true, ...(minimum !== undefined ? { minimum } : {}) };
  }

  /** 见证者 id：HmacWitness 等实现类暴露 witnessId 字段。 */
  private static idOf(witness: unknown): string {
    try {
      const candidate = (witness as { readonly witnessId?: unknown }).witnessId;
      return typeof candidate === 'string' && candidate.trim() !== '' ? candidate : '';
    } catch {
      return '';
    }
  }
}
