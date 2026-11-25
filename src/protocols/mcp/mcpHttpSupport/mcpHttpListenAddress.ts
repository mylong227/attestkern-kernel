
/** `listen()` 回报的实际监听地址（端口 0 时是内核分配的真实端口）。 */
export interface McpHttpListenAddress {
  /** 实际绑定主机。 */
  readonly host: string;
  /** 实际绑定端口（非 0）。 */
  readonly port: number;
}
