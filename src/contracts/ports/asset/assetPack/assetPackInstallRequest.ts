
/** 安装请求。 */
export interface AssetPackInstallRequest {
  /** 包字节（`.ohb` 容器；由调用方读盘或从网络取得——本端口不碰 IO）。 */
  readonly bytes: Uint8Array;
  /**
   * 是否要求签名（**缺省 true**：分发默认严格档）。
   * 显式 `false` 仅用于本地开发：装入资产一律记 `external` 档并在报告里标 `unsigned`。
   */
  readonly requireSignature?: boolean | undefined;
}
