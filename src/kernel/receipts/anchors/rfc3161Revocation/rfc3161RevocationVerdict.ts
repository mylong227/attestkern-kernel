
/** 吊销检查结论。 */
export interface Rfc3161RevocationVerdict {
  /** 是否真的验证过至少一份证据（false = 没查，不是「没吊销」）。 */
  readonly checked: boolean;
  /** 是否判定已吊销。 */
  readonly revoked: boolean;
  /** 人类可读细节（未检查/证据无效时说明原因）。 */
  readonly detail?: string | undefined;
}
