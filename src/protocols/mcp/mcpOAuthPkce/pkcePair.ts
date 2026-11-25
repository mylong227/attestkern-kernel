
/** PKCE 对（RFC 7636；本仓固定 S256）。 */
export interface PkcePair {
  /** 高熵 verifier（base64url，43..128 字符）。 */
  readonly verifier: string;
  /** S256 challenge。 */
  readonly challenge: string;
  /** 固定 S256。 */
  readonly method: 'S256';
}
