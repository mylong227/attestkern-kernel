
/** 客户端适配器选项。 */
export interface SdkMcpClientOptions {
  /** 对外上报的客户端名（协议握手用）。 */
  readonly clientName: string;
  /** 对外上报的客户端版本。 */
  readonly clientVersion: string;
  /** 每个请求的超时（毫秒；缺省由 SDK 决定，当前为 60s）。 */
  readonly timeoutMs?: number | undefined;
}
