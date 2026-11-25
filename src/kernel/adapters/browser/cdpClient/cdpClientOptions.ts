import type { WebSocketLike } from "./webSocketLike.ts";

/** 客户端选项。 */
export interface CdpClientOptions {
  /** 单条命令的超时毫秒数（默认 20s）。 */
  readonly timeoutMs?: number | undefined;
  /** 连接建立的超时毫秒数（默认 15s）。 */
  readonly connectTimeoutMs?: number | undefined;
  /** WebSocket 构造器（默认全局 `WebSocket`，测试可注入假实现）。 */
  readonly webSocket?: ((url: string) => WebSocketLike) | undefined;
}
