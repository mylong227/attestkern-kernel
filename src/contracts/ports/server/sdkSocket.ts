/**
 * SDK 传输插口：文本帧收发 + 生命周期回调（可替换为任意实现）。
 *
 * 为什么在 `server/`：它是内核 RPC 服务端（`contracts/server/jsonRpc.ts` + transport 族）的
 * **对端**——外部 SDK 客户端（`kernel/rpc/sdkClient.ts`）经它接任意传输（WebSocket /
 * 内存管道 / 测试假 socket）。端口恒第三方-free、零实现类（`arch:gate` 强制）；
 * 不进 `src/contracts/index.ts` 桶（公开面 60 符号硬顶），只经深路径消费。
 */
export interface SdkSocket {
  /** 发送一帧文本。 */
  send(text: string): void;
  /** 关闭连接。 */
  close(): void;
  /** 订阅连接建立。 */
  onOpen(handler: () => void): void;
  /** 订阅入站文本帧。 */
  onMessage(handler: (text: string) => void): void;
  /** 订阅连接关闭。 */
  onClose(handler: () => void): void;
  /** 订阅连接错误。 */
  onError(handler: (error: Error) => void): void;
}
