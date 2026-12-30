
/**
 * @beta
 * 解包参数。
 */
export interface UnpackBundleOptions {
  readonly zipPath: string;
  readonly pluginsDir: string;
  /** 与 PluginRegistry 相同的宿主记录根。缺省取 AttestHome。 */
  readonly home?: string;
  readonly workspaceDir: string;
  readonly keyFile?: string | undefined;
  /**
   * 受信发布者公钥清单（ssh-ed25519；2026-11-07 审计 P1-4）。
   *
   * 给出时：包声明了 Ed25519 签名就必须命中清单，否则拒绝解包；未给出时验签只保证
   * 完整性（自包含公钥 = 自签），结果里 `publisherAnchored` 为 false，调用方据此降档。
   */
  readonly trustedPublisherKeys?: readonly string[] | undefined;
}
