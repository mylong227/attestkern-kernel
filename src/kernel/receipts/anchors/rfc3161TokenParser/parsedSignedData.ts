import type { ParsedSignerInfo } from "./parsedSignerInfo.ts";

/** SignedData 中验证所需的字段。 */
export interface ParsedSignedData {
  readonly eContent: Buffer;
  readonly signerInfo: ParsedSignerInfo;
}
