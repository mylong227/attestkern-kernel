
/** 单份证据的检查结果。 */
export interface EvidenceVerdict {
  readonly checked: boolean;
  readonly revoked: boolean;
  readonly detail?: string | undefined;
}
