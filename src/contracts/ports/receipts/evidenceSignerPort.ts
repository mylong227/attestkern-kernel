/** 边界外签名端口：私钥驻留在网关/daemon，内核只提交 DSSE PAE 字节。 */
export interface EvidenceSignerPort {
  /** 签名主体标识（必须与验证策略中的受信身份一致）。 */
  readonly signerId: string;
  /** 对 DSSE PAE 字节签名，返回原始 64 字节 Ed25519 签名。 */
  sign(bytes: Uint8Array): Promise<Uint8Array> | Uint8Array;
}
