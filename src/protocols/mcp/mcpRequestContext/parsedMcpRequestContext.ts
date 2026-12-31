import type { McpClientCapabilities, McpServerInfo } from "../../../contracts/ports/mcp/mcpProtocolTypes.ts";
import { type McpTraceCarrier } from "../mcpTraceContext.ts";

/** 解析后的请求上下文。 */
export interface ParsedMcpRequestContext {
  /** 是否现代（2026-07-28）请求。 */
  readonly modern: boolean;
  /** 请求声明的协议版本（legacy 时 undefined）。 */
  readonly protocolVersion?: string | undefined;
  /**
   * 自报客户端信息。
   *
   * **不是鉴权**：它只用于进程内多客户端的**取消归属**（`notifications/cancelled` 不得关掉
   * 别的客户端的在途调用/订阅），不是身份认证——硬隔离由传输层令牌/宿主鉴权负责。
   */
  readonly clientInfo?: McpServerInfo | undefined;
  /** 客户端能力（legacy 时为空对象）。 */
  readonly clientCapabilities: McpClientCapabilities;
  /** trace 载体（`_meta` 带 traceparent 时）。 */
  readonly trace?: McpTraceCarrier | undefined;
  /**
   * 本次请求的取消信号（可选，2026-12-12 CR5/p25-4）。
   *
   * `McpServer` 为每个在途 `tools/call` 建一个 `AbortController` 并在
   * `notifications/cancelled`（归属校验通过）时中止；方法服务据此把取消下传给工具端口
   * （`ToolContext.signal`），长工具因此可被结构性取消。
   */
  readonly signal?: AbortSignal | undefined;
  readonly reportProgress?: import('../../../contracts/ports/tool/tool/toolContext.ts').ToolContext['reportProgress'];
}
