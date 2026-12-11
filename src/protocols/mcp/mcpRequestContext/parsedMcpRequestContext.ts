import type { McpClientCapabilities, McpServerInfo } from "../../../contracts/ports/mcp/mcpProtocolTypes.ts";
import { type McpTraceCarrier } from "../mcpTraceContext.ts";

/** 解析后的请求上下文。 */
export interface ParsedMcpRequestContext {
  /** 是否现代（2026-07-28）请求。 */
  readonly modern: boolean;
  /** 请求声明的协议版本（legacy 时 undefined）。 */
  readonly protocolVersion?: string | undefined;
  /** 自报客户端信息（不用于安全决策）。 */
  readonly clientInfo?: McpServerInfo | undefined;
  /** 客户端能力（legacy 时为空对象）。 */
  readonly clientCapabilities: McpClientCapabilities;
  /** trace 载体（`_meta` 带 traceparent 时）。 */
  readonly trace?: McpTraceCarrier | undefined;
}
