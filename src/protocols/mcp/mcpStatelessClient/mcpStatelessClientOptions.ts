import type { McpInputHandler } from "../../../contracts/ports/mcp/mcpInputHandler.ts";
import type { HostResumeGate } from "../../../contracts/ports/host/hostResumeGate.ts";
import type { McpClientCapabilities } from "../../../contracts/ports/mcp/mcpProtocolTypes.ts";
import type { Transport } from "../../../contracts/ports/server/transport.ts";
import type { McpTraceCarrier } from "../mcpTraceContext.ts";

/** v2 客户端选项。 */
export interface McpStatelessClientOptions {
  readonly transport: Transport;
  readonly timeoutMs?: number | undefined;
  readonly clientName?: string | undefined;
  readonly clientVersion?: string | undefined;
  /** 每请求声明的客户端能力（缺省：注入 inputHandler 时声明 elicitation，否则空对象）。 */
  readonly clientCapabilities?: McpClientCapabilities | undefined;
  /** MRTR 输入回路（缺省 fail-closed：server 要求输入时直接报错）。 */
  readonly inputHandler?: McpInputHandler | undefined;
  /** trace 载体（对象固定使用，函数每次请求求值；缺省取当前上下文/既有 trace id）。 */
  readonly trace?: McpTraceCarrier | (() => McpTraceCarrier | undefined) | undefined;
  /** 是否在 `_meta` 中注入 trace 上下文（默认 true）。 */
  readonly tracePropagation?: boolean | undefined;
  /** 当前 trace id 读取（组合根经 host.log.currentTrace 注入；缺省不读 kernel trace）。 */
  readonly currentTrace?: (() => string | undefined) | undefined;
  /** 宿主恢复现场读取端口（组合根经 host.resume 注入；缺省用 NoopHostResumeGate）。 */
  readonly resume?: HostResumeGate | undefined;
}
