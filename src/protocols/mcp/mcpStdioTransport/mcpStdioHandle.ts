import { type ChildProcess } from "node:child_process";
import type { Transport } from "../../../contracts/ports/server/transport.ts";

/**
 * @beta
 * 已启动的 MCP 服务器句柄。
 */
export interface McpStdioHandle {
  readonly transport: Transport;
  readonly process: ChildProcess;
  /** 启动失败或进程提前退出时 reject（竞速用，已内部吞掉未处理拒绝）。 */
  readonly failure: Promise<never>;
  readonly close: () => void;
}
