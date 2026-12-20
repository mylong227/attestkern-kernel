/**
 * 宿主子进程清理能力端口（阶段3步骤3.4-c3-f）。
 *
 * 协议层（stdio 传输）需要跨平台树杀子进程，但 `ProcessTreeKiller` 用子进程 I/O，不得让协议层
 * 直连实现。本端口由组合根装配，协议层只认此契约。
 */
export interface HostProcesses {
  /** 按 pid 树杀（含孙进程）。 */
  killPid(pid: number): void;
}
