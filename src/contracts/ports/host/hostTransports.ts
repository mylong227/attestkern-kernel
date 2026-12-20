import type { Transport } from '../server/transport.ts';

/**
 * 宿主传输构造能力端口（阶段3步骤3.4-c3-g，protocols-host 收官）。
 *
 * 协议层（stdio / 行式传输）需要构造 `LineTransport`，但它是 kernel 的 I/O 实现
 * （内部读 env、记日志、持有读端状态），不得让协议层直连。本端口由组合根装配，
 * 协议层只认返回的 {@link Transport} 契约。
 */
export interface HostTransports {
  /**
   * 构造行式 JSON-RPC 传输（stdio / 管道通用）。
   * @param readLine 逐行读取源（收到一行即回调；只在构造期被消费）。
   * @param writeLine 行写出目标。
   * @param onClose EOF 通知源（可选）：流关闭/读端结束时回调一次。
   * @returns 传输契约实例。
   */
  line(
    readLine: (onLine: (line: string) => void) => void,
    writeLine: (line: string) => void,
    onClose?: (onClose: () => void) => void,
  ): Transport;
}
