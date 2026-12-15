import { HashChain } from '../../util/hashChain.ts';
import type { WitnessAttestation } from '../../../contracts/ports/receipts/witnessAttestation.ts';
import type { WitnessPort } from '../../../contracts/ports/receipts/witnessPort.ts';

/** 本地/自建 HMAC 见证者：用于客户自管 witness 与测试；不冒充第三方透明日志。 */
export class HmacWitness implements WitnessPort {
  private static readonly SEP = '\u0000';

  public constructor(
    private readonly witnessId: string,
    private readonly secret: string,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

  /** 对摘要签发见证；空密钥 fail-closed 返回空数组。 */
  public async attest(summaryHash: string): Promise<readonly WitnessAttestation[]> {
    if (this.secret === '' || !/^[a-f0-9]{64}$/u.test(summaryHash)) return [];
    return [{
      witnessId: this.witnessId,
      summaryHash,
      proof: HashChain.hash(HashChain.GENESIS, `${this.witnessId}${HmacWitness.SEP}${summaryHash}`, HmacWitness.SEP, this.secret),
      attestedAt: this.clock(),
    }];
  }

  /** 常量时间复核：证明必须由本见证者、本密钥对本摘要签发。 */
  public verify(attestation: WitnessAttestation): boolean {
    if (attestation.witnessId !== this.witnessId || this.secret === '') return false;
    if (!/^[a-f0-9]{64}$/u.test(attestation.summaryHash) || !/^[a-f0-9]{64}$/u.test(attestation.proof)) return false;
    const expected = HashChain.hash(
      HashChain.GENESIS,
      `${this.witnessId}${HmacWitness.SEP}${attestation.summaryHash}`,
      HmacWitness.SEP,
      this.secret,
    );
    return HashChain.equal(expected, attestation.proof);
  }
}
