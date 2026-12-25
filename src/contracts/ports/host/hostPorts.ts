/**
 * 宿主回环端口分配能力端口（阶段3步骤3.4-c3-f）。
 *
 * 协议层需要分配 Fetch 可连接的回环临时端口（`SafePort.acquire`），但 `SafePort` 经注入的分配器用 node:net 探测端口，
 * 属 I/O，不得让协议层直连实现。本端口由组合根装配，协议层只认此契约。
 */
export interface HostPorts {
  /** 取得一个 Fetch 可连接的回环临时端口。 */
  acquire(host: string): Promise<number>;
  /** 该端口是否被 Fetch 规范禁止。 */
  isBlocked(port: number): boolean;
}
