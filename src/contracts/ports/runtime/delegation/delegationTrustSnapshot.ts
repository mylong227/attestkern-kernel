
/** 信任根快照（`DelegationTrustRegistry.toJSON`）。 */
export interface DelegationTrustSnapshot {
  readonly issuers: readonly { readonly kid: string; readonly publicKeySsh: string }[];
  readonly revoked: readonly string[];
}
