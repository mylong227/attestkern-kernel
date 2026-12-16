/** in-toto subject 的摘要集合；sha256 为必填，可并行携带其它算法摘要。 */
export interface InTotoDigest {
  readonly sha256: string;
  readonly [algorithm: string]: string | undefined;
}
