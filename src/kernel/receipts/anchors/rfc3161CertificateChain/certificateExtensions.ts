
/** 扩展读取结果。 */
export interface CertificateExtensions {
  /** EKU OID 列表（无该扩展时为空）。 */
  readonly extKeyUsage: readonly string[];
  /** EKU 扩展是否 critical。 */
  readonly extKeyUsageCritical: boolean;
  /** keyUsage 原始位（无该扩展时为 undefined）。 */
  readonly keyUsage: Buffer | undefined;
  /** basicConstraints.cA（无该扩展时为 false）。 */
  readonly basicConstraintsCa: boolean;
  /** basicConstraints.pathLenConstraint（无该字段时为 undefined）。 */
  readonly basicConstraintsPathLen: number | undefined;
}
