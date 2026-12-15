import type { ReceiptTrustTier } from '../../../contracts/ports/receipts/receiptTrustTier.ts';
import type { WitnessAttestation } from '../../../contracts/ports/receipts/witnessAttestation.ts';
import type { WitnessVerdict } from '../../../contracts/ports/receipts/witnessVerdict.ts';
import type { WitnessPort } from '../../../contracts/ports/receipts/witnessPort.ts';

/** 见证 quorum 复核器：区分内部一致、锚定与多方见证三档。 */
export class WitnessQuorumVerifier {
  /**
   * @param witnesses 已信任的见证者（按 id 可解析）。
   * @param quorum 达到 witnessed 档所需的不同见证者数量（>=1）。
   */
  public constructor(
    private readonly witnesses: readonly WitnessPort[],
    private readonly quorum: number = 2,
    private readonly anchored: boolean = false,
  ) {}

  /** 法定人数（至少 1）。 */
  private get required(): number { return Math.max(1, this.quorum); }

  /** 复核摘要的见证档位；任何证明不通过都不升级。 */
  public verify(summaryHash: string, attestations: readonly WitnessAttestation[]): WitnessVerdict {
    const byId = new Map(
      this.witnesses
        .map((witness) => [WitnessQuorumVerifier.idOf(witness), witness] as const)
        .filter(([id]) => id !== ''),
    );
    const validIds = new Set<string>();
    const reasons: string[] = [];
    for (const attestation of attestations) {
      if (attestation.summaryHash !== summaryHash) {
        reasons.push(`摘要不匹配：${attestation.witnessId}`);
        continue;
      }
      const witness = byId.get(attestation.witnessId);
      if (witness === undefined || !witness.verify(attestation)) {
        reasons.push(`证明无效：${attestation.witnessId}`);
        continue;
      }
      validIds.add(attestation.witnessId);
    }
    const valid = validIds.size;
    let tier: ReceiptTrustTier = 'self-consistent';
    if (valid >= this.required) tier = 'witnessed';
    else if (this.anchored || valid > 0) tier = 'anchored';
    return {
      tier,
      requiredQuorum: this.required,
      validAttestations: valid,
      reasons,
    };
  }

  /** 见证者 id：HmacWitness 等实现类暴露 witnessId 字段。 */
  private static idOf(witness: WitnessPort): string {
    const candidate = (witness as { readonly witnessId?: unknown }).witnessId;
    return typeof candidate === 'string' ? candidate : '';
  }
}
