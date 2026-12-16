import type { InTotoSubject } from './inTotoSubject.ts';

/** in-toto Statement v1（DSSE/in-toto 证据载荷）。 */
export interface InTotoStatement {
  readonly _type: 'https://in-toto.io/Statement/v1';
  readonly subject: readonly InTotoSubject[];
  readonly predicateType: string;
  readonly predicate: Readonly<Record<string, unknown>>;
}
