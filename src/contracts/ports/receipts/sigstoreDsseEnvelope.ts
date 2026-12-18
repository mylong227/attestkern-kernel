/** bundle v0.3 的 DSSE 信封（只验结构，字节由内核重算）。 */
export interface SigstoreDsseEnvelope {
  readonly payloadType: string;
  /** base64 编码的 payload。 */
  readonly payload: string;
  readonly signatures: readonly { readonly keyid?: string; readonly sig: string }[];
}
