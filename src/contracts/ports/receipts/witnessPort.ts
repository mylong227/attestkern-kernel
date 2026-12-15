import type { WitnessAttestation } from './witnessAttestation.ts';

/**
 * 外部见证端口：把回执/审计摘要提交给独立信任源。
 *
 * 诚实语义：提交失败返回空数组，绝不伪造见证；复核方据此保持 self-consistent 档，
 * 而不是把本地一致性冒充为外部不可抵赖。
 */
export interface WitnessPort {
  /** 对摘要取证；失败或不可达时返回空数组。 */
  attest(summaryHash: string): Promise<readonly WitnessAttestation[]>;
  /** 离线验证一份见证证明是否由本见证者签发且绑定该摘要。 */
  verify(attestation: WitnessAttestation): boolean;
}
