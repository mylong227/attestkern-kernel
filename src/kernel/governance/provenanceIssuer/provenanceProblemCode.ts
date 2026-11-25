
/** 系谱复核问题的**可机读码**（§12.1-4）。 */
export type ProvenanceProblemCode =
  | 'chain-broken'
  | 'evidence-missing'
  | 'hash-mismatch'
  | 'chain-link-broken'
  | 'anchor-mismatch'
  | 'untrusted-issuer'
  | 'signature-invalid'
  | 'signature-unchecked'
  | 'malformed-certificate';
