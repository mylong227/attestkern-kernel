
/** 吊销证据输入（全部由复核方带外提供）。 */
export interface Rfc3161RevocationEvidence {
  /** CRL（PEM 文本或 base64 DER）。 */
  readonly crls?: readonly string[] | undefined;
  /** OCSP BasicResponse（PEM 文本或 base64 DER）。 */
  readonly ocspResponses?: readonly string[] | undefined;
}
