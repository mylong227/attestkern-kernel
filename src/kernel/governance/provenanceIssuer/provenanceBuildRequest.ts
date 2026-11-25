import type { ProvenanceIssuerIdentity } from "./provenanceIssuerIdentity.ts";

/** 构建请求。 */
export interface ProvenanceBuildRequest {
  /** 包名。 */
  readonly packName: string;
  /** 签发时刻（ISO；由调用方给，保证证书可复现——不读墙钟）。 */
  readonly issuedAt: string;
  /** 要出证的资产（名 + 可选的失败签来源映射）。 */
  readonly assets: readonly {
    readonly name: string;
    readonly failureSignature?: string | undefined;
  }[];
  /** 签发身份（缺省 = 未签名证书）。 */
  readonly identity?: ProvenanceIssuerIdentity | undefined;
}
