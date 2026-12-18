/** Sigstore bundle v0.3 离线验证策略（信任根与身份由宿主钉住）。 */
export interface SigstoreBundlePolicy {
  /** TUF 信任根摘要（hex）；必须与 bundle 携带的 trustRootDigest 一致。 */
  readonly trustedRootDigest: string;
  /** 签发身份（证书 SAN / workload identity）。 */
  readonly identity: string;
  /** 签发方 issuer，必须与证书文本同时出现。 */
  readonly issuer: string;
  /** 是否要求透明日志包含证明。 */
  readonly requireTlog: boolean;
}
