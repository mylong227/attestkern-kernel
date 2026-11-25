import type { DelegationVerifierPort } from "./delegationVerifierPort.ts";

/** 跨 issuer 信任根：kid → 验签身份；查不到即 UNTRUSTED_ISSUER。 */
export interface DelegationTrustStore {
  verifierFor(kid: string): DelegationVerifierPort | undefined;
}
