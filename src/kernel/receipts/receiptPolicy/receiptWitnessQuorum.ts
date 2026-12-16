import type { Rfc3161TrustInput } from "../anchors/rfc3161Verifier.ts";

/** 见证人 quorum 配置。 */
export interface ReceiptWitnessQuorum {
  /** 需要的不同 TSA 签名者数量（按 signerFingerprint 去重）。 */
  readonly threshold: number;
  /** 需容忍的不诚实见证者数量（缺省 0；与 threshold 共同满足 2k-n>f）。 */
  readonly faulty?: number | undefined;
  /** 每个见证人的 TSA 信任输入（复核方带外固定）。 */
  readonly trusts: readonly Rfc3161TrustInput[];
}
