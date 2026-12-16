import type { ReceiptTrustTier } from '../../../contracts/ports/receipts/receiptTrustTier.ts';
import type { WitnessAttestation } from '../../../contracts/ports/receipts/witnessAttestation.ts';
import type { WitnessVerdict } from '../../../contracts/ports/receipts/witnessVerdict.ts';
import type { WitnessPort } from '../../../contracts/ports/receipts/witnessPort.ts';
import type { WitnessQuorumOptions } from '../../../contracts/ports/receipts/witnessQuorumOptions.ts';
import { Shape } from '../../util/shapeGuard/shape.ts';
import { WitnessThreshold } from './witnessThreshold.ts';

/** 见证 quorum 复核器：区分内部一致、锚定与多方见证三档。 */
export class WitnessQuorumVerifier {
  private static readonly HASH_SHAPE = Shape.matching(/^[a-f0-9]{64}$/u);
  private static readonly ATTESTATION_SHAPE = Shape.objectOf({
    witnessId: Shape.matching(/\S/u),
    summaryHash: WitnessQuorumVerifier.HASH_SHAPE,
    proof: Shape.matching(/\S/u),
    attestedAt: Shape.isString,
  });

  /**
   * @param witnesses 已信任的见证者（按 id 可解析）。
   * @param options quorum、容错数与是否已有外部锚。
   */
  public constructor(
    private readonly witnesses: readonly WitnessPort[],
    options: WitnessQuorumOptions = {},
  ) {
    const rawOptions: unknown = options;
    const source = Shape.isObject(rawOptions) ? rawOptions : {};
    this.quorum = source['quorum'] === undefined
      ? 2
      : typeof source['quorum'] === 'number' ? source['quorum'] : Number.NaN;
    this.faulty = source['faulty'] === undefined
      ? 0
      : typeof source['faulty'] === 'number' ? source['faulty'] : Number.NaN;
    this.anchored = source['anchored'] === true;
  }

  private readonly quorum: number;
  private readonly faulty: number;
  private readonly anchored: boolean;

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
    const thresholdSafe = invalidWitnesses === 0 && !duplicateIds &&
      WitnessThreshold.tolerates(totalWitnesses, this.quorum, this.faulty);
    const validIds = new Set<string>();
    const reasons: string[] = [];
    if (!summaryValid) reasons.push('INVALID_SUMMARY_HASH');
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
    }
    const valid = validIds.size;
    let tier: ReceiptTrustTier = 'self-consistent';
    if (thresholdSafe && this.quorum >= 1 && valid >= this.quorum) tier = 'witnessed';
    else if (this.anchored || valid > 0) tier = 'anchored';
    return {
      tier,
      totalWitnesses,
      requiredQuorum: this.quorum,
      faultTolerance: this.faulty,
      thresholdSafe,
      validAttestations: valid,
      reasons,
    };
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
