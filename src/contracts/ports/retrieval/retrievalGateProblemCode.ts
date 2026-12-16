/** 检索期投毒闸门的机读问题码（fail-closed 判据，非人类文案）。 */
export type RetrievalGateProblemCode =
  | 'empty-text'
  | 'untrusted-source'
  | 'injection-detected'
  | 'expired'
  | 'tombstoned'
  | 'scan-error';
