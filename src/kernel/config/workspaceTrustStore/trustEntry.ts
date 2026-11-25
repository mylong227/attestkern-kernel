
/** 单个信任条目。 */
export interface TrustEntry {
  /** 工作区配置指纹（sha256）。 */
  readonly configHash: string;
  /** 授权时间（ISO）。 */
  readonly trustedAt: string;
}
