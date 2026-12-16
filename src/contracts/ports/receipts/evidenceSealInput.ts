import type { EvidenceAnchor } from './evidenceAnchor.ts';
import type { InTotoStatement } from './inTotoStatement.ts';

/** 证据信封构建输入：待签 payload、签名主体与签名函数。 */
export interface EvidenceSealInput {
  /** 被保护的 Statement（JCS 规范化后作为 payload）。 */
  readonly statement: InTotoStatement;
  /** payload 类型 URI。 */
  readonly payloadType: 'application/vnd.in-toto+json';
  /** 签名主体标识。 */
  readonly signerId: string;
  /** 对签署输入（UTF-8 字节）的签名函数（Ed25519；注入以支持外部签名主体）。 */
  readonly sign: (bytes: Uint8Array) => Uint8Array;
  /** 外部锚（可为空）。 */
  readonly anchors?: readonly EvidenceAnchor[] | undefined;
}
