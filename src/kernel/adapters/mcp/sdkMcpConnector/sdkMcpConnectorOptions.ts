
/** 连接器选项（客户端元数据）。 */
export interface SdkMcpConnectorOptions {
  /** 对外上报的客户端名（缺省 `omniharness`）。 */
  readonly clientName?: string | undefined;
  /** 对外上报的客户端版本（缺省 `0.1.0`）。 */
  readonly clientVersion?: string | undefined;
}
