import { type TrustMaterial } from "../rfc3161TrustResolver.ts";

/** 签名阶段产出的事实（吊销/最终结论复用）。 */
export interface SignatureFacts {
  readonly material: TrustMaterial;
  readonly chainFacts: { readonly chainChecked?: boolean; readonly chainTrusted?: boolean };
  readonly leafCertificatePem: string | undefined;
  readonly issuerCertificatePem: string | undefined;
}
