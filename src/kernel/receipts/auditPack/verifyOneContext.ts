import type { Rfc3161TrustInput } from "../anchors/rfc3161Verifier.ts";
import type { TrustStore } from "./trustStore.ts";

/** 单条回执复核的链内上下文（收成一个对象，避免参数膨胀）。 */
export interface VerifyOneContext {
  /** 前驱哈希（创世传全零）。 */
  readonly previousHash: string;
  /** 期望序号。 */
  readonly expectedSeq: number;
  /** 回执签名信任根（可选）。 */
  readonly trustStore: TrustStore | undefined;
  /** TSA 信任输入（可选；不给则锚定只能到 `untrusted`）。 */
  readonly anchorTrust: Rfc3161TrustInput | undefined;
  /** 期望签发方（可选；给出时逐条核对载荷 issuerId——重贴标签检出）。 */
  readonly expectedIssuerId: string | undefined;
}
