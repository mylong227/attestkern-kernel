
/** 吊销检查上下文。 */
export interface Rfc3161RevocationInput {
  /** 叶子证书 PEM（被检查的 TSA 签名证书）。 */
  readonly leafCertificatePem: string;
  /** 签发者证书 PEM（验 CRL/OCSP 签名；缺省尝试叶子自签）。 */
  readonly issuerCertificatePem?: string | undefined;
  /** 令牌 genTime（吊销时间窗口的基准）。 */
  readonly genTime: Date;
}
