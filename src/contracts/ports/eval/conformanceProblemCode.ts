/** conformance 比对判据的机读问题码。 */
export type ConformanceProblemCode =
  | 'requirement-set-mismatch'
  | 'requirements-hash-mismatch'
  | 'expected-failure-passed'
  | 'unexpected-failure'
  | 'missing-check'
  | 'invalid-input';
