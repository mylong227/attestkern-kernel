
/** `listen()` 的返回（port 0 时为真实端口）。 */
export interface WorkbenchListenAddress {
  readonly host: string;
  readonly port: number;
  /** 便捷拼装的健康检查 URL。 */
  readonly url: string;
}
