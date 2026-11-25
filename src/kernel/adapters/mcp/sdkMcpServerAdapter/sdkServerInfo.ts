
/** SDK 服务端元数据（握手时上报）。 */
export interface SdkServerInfo {
  /** 服务器名称（如 `omniharness`）。 */
  readonly name: string;
  /** 服务器版本。 */
  readonly version: string;
}
