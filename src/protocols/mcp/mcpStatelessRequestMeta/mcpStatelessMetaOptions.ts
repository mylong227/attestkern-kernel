import type { McpInputHandler } from "../../../contracts/ports/mcp/mcpInputHandler.ts";
import type { McpClientCapabilities } from "../../../contracts/ports/mcp/mcpProtocolTypes.ts";
import { type McpTraceCarrier } from "../mcpTraceContext.ts";

/** 每请求 `_meta` 所需的客户端声明。 */
export interface McpStatelessMetaOptions {
  /** 客户端名（缺省 `attestkern`）。 */
  readonly clientName?: string | undefined;
  /** 客户端版本（缺省 `0.2.0`）。 */
  readonly clientVersion?: string | undefined;
  /** 显式声明的客户端能力（优先于输入回路推断）。 */
  readonly clientCapabilities?: McpClientCapabilities | undefined;
  /** MRTR 输入回路（存在时声明 elicitation 能力）。 */
  readonly inputHandler?: McpInputHandler | undefined;
  /** trace 载体（对象固定使用，函数每次请求求值）。 */
  readonly trace?: McpTraceCarrier | (() => McpTraceCarrier | undefined) | undefined;
  /** 是否在 `_meta` 中注入 trace 上下文（默认 true）。 */
  readonly tracePropagation?: boolean | undefined;
  /**
   * 当前异步上下文的 trace id（由组合根经 host.log.currentTrace 注入；阶段3步骤3.4-c3-g）。
   * 缺省 undefined：只用协议层自己的 {@link McpTraceContext} 载体，不读 kernel trace。
   */
  readonly currentTrace?: (() => string | undefined) | undefined;
}
