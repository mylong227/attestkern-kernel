import type { RpcMessage } from '../../../contracts/server/jsonRpc.ts';

/** ACP 传输端口：JSON-RPC 消息的双向收发（stdio / 内存测试替身）。 */
export interface AcpTransport {
  /**
   * 发送一条 JSON-RPC 消息。
   * @param message 待发送消息（请求/响应/通知）。
   */
  send(message: RpcMessage): void;
  /**
   * 订阅入站消息。
   * @param callback 收到消息时的回调。
   */
  onMessage(callback: (message: RpcMessage) => void): void;
  /**
   * 可选：订阅传输关闭（stdin EOF / 进程断开）。
   * @param callback 关闭回调。
   */
  onClose?(callback: () => void): void;
  /** 可选：主动关闭传输。 */
  close?(): void;
}
