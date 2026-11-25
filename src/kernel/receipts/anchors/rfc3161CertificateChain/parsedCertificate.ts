import { X509Certificate } from "node:crypto";

/** 一条已解析的证书（X509Certificate + DER）。 */
export interface ParsedCertificate {
  readonly certificate: X509Certificate;
  readonly der: Buffer;
  readonly derFingerprint: string;
}
