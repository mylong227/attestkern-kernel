/**
 * TUF 信任根快照（宿主从 Sigstore TUF 仓库获取后注入，内核零网络）。
 * 只携带验证所需的最小面：规范化字节摘要、签名阈值证据、有效期窗口。
 */
export interface TufTrustRoot {
  /** 规范化 trusted_root.json 字节的 SHA-256（hex）；作为 bundle 的信任根 pin。 */
  readonly digest: string;
  /** 元数据版本号（TUF 单调正整数，防回滚）。 */
  readonly version: number;
  /** 生效时刻（Unix ms，含）。 */
  readonly validFromMs: number;
  /** 失效时刻（Unix ms，不含）。 */
  readonly expiresAtMs: number;
  /** 满足阈值的有效根签名数量。 */
  readonly validSignatures: number;
  /** TUF 根角色声明的签名阈值。 */
  readonly threshold: number;
}
