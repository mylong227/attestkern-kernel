import type { KeyObject } from "node:crypto";

/** 链校验结论。 */
export interface Rfc3161ChainVerdict {
  /** 是否通过（全部判据为真）。 */
  readonly ok: boolean;
  /** 叶子证书公钥（通过时给出；未通过时为 undefined）。 */
  readonly leafKey: KeyObject | undefined;
  /** 叶子公钥指纹（SPKI DER 的 SHA-256，冒号大写十六进制）。 */
  readonly leafFingerprint: string | undefined;
  /** 信任根 DER 的 SHA-256 指纹（通过时给出）。 */
  readonly rootFingerprint: string | undefined;
  /** 链长度（叶子 + 中间 + 根）。 */
  readonly depth: number;
  /** 失败原因（`ok` 为 true 时为空）。 */
  readonly detail: string | undefined;
  /** 叶子证书 PEM（通过时给出；吊销检查需要）。 */
  readonly leafCertificatePem?: string | undefined;
  /** 直接签发者证书 PEM（通过时给出；CRL/OCSP 验签需要）。 */
  readonly issuerCertificatePem?: string | undefined;
}
