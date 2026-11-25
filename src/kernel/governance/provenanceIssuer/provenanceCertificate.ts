import type { ProvenanceAsset } from "./provenanceAsset.ts";

/** 系谱证书。 */
export interface ProvenanceCertificate {
  /** 证书格式版本。 */
  readonly version: 1;
  /** 被出证的包。 */
  readonly pack: { readonly name: string; readonly issuedAt: string };
  /** 台账链的可信度（构建时的完整性结论）。 */
  readonly chain: {
    readonly verified: boolean;
    readonly entries: number;
    /**
     * **证据起点锚点**：本证书覆盖的证据里最早那一条的 `prev`（无证据时为全零创世值）。
     *
     * 为什么必须有：没有它，"把第一条证据删掉"会产出一份**自洽**的证书
     * （剩下的条目之间仍首尾相接），收证方无从发现中间被抽走了东西。
     * 有锚点 ⇒ 首条证据的 `prev` 必须等于证书声称的锚点（判据 ③ 钉死）。
     */
    readonly coverageAnchor: string;
    readonly brokenAt?: number | undefined;
    readonly reason?: string | undefined;
  };
  /** 逐资产系谱。 */
  readonly assets: readonly ProvenanceAsset[];
  /** 签发方签名（缺省 = 未签名证书，仍然可复核哈希链）。 */
  readonly issuer?:
    { readonly publicKeySsh: string; readonly signatureEd25519: string } | undefined;
}
