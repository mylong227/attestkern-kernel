import type { EvidenceAnchor } from './evidenceAnchor.ts';
import type { InTotoStatement } from './inTotoStatement.ts';

/** 异步边界外签名所需的最小请求（不携带私钥或签名函数）。 */
export interface EvidenceSigningRequest {
  readonly statement: InTotoStatement;
  readonly payloadType: 'application/vnd.in-toto+json';
  readonly anchors?: readonly EvidenceAnchor[] | undefined;
}
