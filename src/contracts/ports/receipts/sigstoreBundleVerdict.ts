/** 机读验证结论。 */
export interface SigstoreBundleVerdict {
  readonly valid: boolean;
  readonly reasons: readonly string[];
  readonly signatureValid: boolean;
  readonly identityBound: boolean;
  readonly tlogVerified: boolean;
}
