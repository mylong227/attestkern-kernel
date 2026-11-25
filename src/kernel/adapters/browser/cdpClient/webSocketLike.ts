
/** 本类用到的最小 WebSocket 面（避免依赖 DOM lib 类型）。 */
export interface WebSocketLike {
  /** 发送文本帧。 */
  send(data: string): void;
  /** 关闭连接。 */
  close(): void;
  /** 事件订阅（Node 全局 WebSocket 兼容 EventTarget 接口）。 */
  addEventListener(type: string, listener: (event: unknown) => void): void;
}
