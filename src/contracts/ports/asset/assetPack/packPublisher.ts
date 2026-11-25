
/** 资产包发布者（验签用的公钥来自这里，而非验签方自持的私钥）。 */
export interface PackPublisher {
  /** 发布者运行时身份 id。 */
  readonly runtimeId: string;
  /** 发布者公钥（`ssh-ed25519 <base64>`，与既有身份端口同格式）。 */
  readonly publicKeySsh: string;
}
