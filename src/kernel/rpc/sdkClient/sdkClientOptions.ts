import type { SdkSocket } from "../../../contracts/ports/server/sdkSocket.ts";

/** SDK 客户端选项。 */
export interface SdkClientOptions {
  readonly socket: SdkSocket;
  /** 请求超时（毫秒，默认 30000）。 */
  readonly timeoutMs?: number;
}
