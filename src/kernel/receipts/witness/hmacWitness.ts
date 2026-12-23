import { HashChain } from '../../util/api/chain.ts';
import type { WitnessAttestation } from '../../../contracts/ports/receipts/witnessAttestation.ts';
import type { WitnessPort } from '../../../contracts/ports/receipts/witnessPort.ts';

/** 本地/自建 HMAC 见证者：用于客户自管 witness 与测试；不冒充第三方透明日志。 */
export class HmacWitness implements WitnessPort {
  private static readonly SEP = '\u0000';

  public constructor(
    private readonly witnessId: string,
    private readonly secret: string,
    private readonly clock: () => string = () => new Date().toISOString(),
    private readonly committedCount?: () => number,
  ) {}

  /** 对摘要签发见证；空密钥 fail-closed 返回空数组。 */
  public async attest(summaryHash: string): Promise<readonly WitnessAttestation[]> {
    if (this.secret === '' || !/^[a-f0-9]{64}$/u.test(summaryHash)) return [];
    const committed = this.observedCommittedCount();
    return [{
      witnessId: this.witnessId,
      summaryHash,
      proof: HashChain.hash(
        HashChain.GENESIS,
        HmacWitness.materialOf(this.witnessId, summaryHash, committed),
        HmacWitness.SEP,
        this.secret,
      ),
      attestedAt: this.clock(),
      ...(committed !== undefined ? { committedCount: committed } : {}),
    }];
  }

  /** 常量时间复核：证明必须由本见证者、本密钥对本摘要签发。 */
  public verify(attestation: WitnessAttestation): boolean {
    if (attestation.witnessId !== this.witnessId || this.secret === '') return false;
    if (!/^[a-f0-9]{64}$/u.test(attestation.summaryHash) || !/^[a-f0-9]{64}$/u.test(attestation.proof)) return false;
    if (attestation.committedCount !== undefined &&
        (!Number.isSafeInteger(attestation.committedCount) || attestation.committedCount < 0)) {
      return false;
    }
    const expected = HashChain.hash(
      HashChain.GENESIS,
      HmacWitness.materialOf(this.witnessId, attestation.summaryHash, attestation.committedCount),
      HmacWitness.SEP,
      this.secret,
    );
    return HashChain.equal(expected, attestation.proof);
  }

  /** 当前见证者观察到的已提交条数；缺失/非法返回 undefined（不伪造计数）。 */
  private observedCommittedCount(): number | undefined {
    const value = this.committedCount?.();
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }

  /** 签名材料：计数可选；含计数时一并认证，防事后篡改/删字段。 */
  private static materialOf(witnessId: string, summaryHash: string, committedCount?: number): string {
    const base = `${witnessId}${HmacWitness.SEP}${summaryHash}`;
    return committedCount === undefined ? base : `${base}${HmacWitness.SEP}${String(committedCount)}`;
  }
}
