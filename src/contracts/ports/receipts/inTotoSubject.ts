import type { InTotoDigest } from './inTotoDigest.ts';

/** in-toto Statement v1 的 subject。 */
export interface InTotoSubject {
  readonly name: string;
  readonly digest: InTotoDigest;
}
