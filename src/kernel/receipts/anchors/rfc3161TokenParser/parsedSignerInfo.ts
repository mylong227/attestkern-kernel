import { DerElement } from "../derElement.ts";

/** SignerInfo 中验证所需的字段（算法 OID 保留原始值，支持性由调用处判定）。 */
export interface ParsedSignerInfo {
  readonly digestAlgorithmOid: string;
  readonly signatureAlgorithmOid: string;
  readonly signedAttrs: DerElement | undefined;
  readonly signature: Buffer;
}
