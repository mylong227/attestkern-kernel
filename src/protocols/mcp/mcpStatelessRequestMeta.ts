/**
 * MCP 2026-07-28 无状态客户端的每请求 `_meta` 构造。
 *
 * 无状态协议不在连接上做 initialize 握手，协议版本、客户端信息、客户端能力与 trace
 * 上下文必须逐请求携带。本类只负责这四类字段的装配与 trace 载体选择，不持有传输状态。
 */
import type { McpClientCapabilities } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import { Logger } from '../../kernel/protocolsSupport.ts';
import { McpProtocol } from './mcpProtocol.ts';
import type { McpStatelessMetaOptions } from "./mcpStatelessRequestMeta/mcpStatelessMetaOptions.ts";
import { McpTraceContext,type McpTraceCarrier } from './mcpTraceContext.ts';
export type { McpStatelessMetaOptions } from "./mcpStatelessRequestMeta/mcpStatelessMetaOptions.ts";

/**
 * 无状态客户端的 `_meta` 构造器。
 */
export class McpStatelessRequestMeta {
  /**
   * @param options 客户端声明与 trace 配置。
   */
  public constructor(private readonly options: McpStatelessMetaOptions) {}

  /**
   * 构造本次请求的 `_meta`。
   * @returns 协议版本、客户端信息、能力与 trace 字段（返回新对象）。
   */
  public build(): Record<string, unknown> {
    const meta: Record<string, unknown> = {
      [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
      [McpProtocol.META_CLIENT_INFO]: {
        name: this.options.clientName ?? 'omniharness',
        version: this.options.clientVersion ?? '0.2.0',
      },
      [McpProtocol.META_CLIENT_CAPABILITIES]: this.capabilitiesOf(),
    };
    const carrier = this.traceOf();
    return carrier === undefined ? meta : McpTraceContext.inject(meta, carrier);
  }

  /**
   * 客户端能力（显式配置优先；否则有输入回路时声明 elicitation）。
   * @returns 能力声明。
   */
  private capabilitiesOf(): McpClientCapabilities {
    if (this.options.clientCapabilities !== undefined) return this.options.clientCapabilities;
    return this.options.inputHandler === undefined ? {} : { elicitation: {} };
  }

  /**
   * 取本次请求的 trace 载体。
   * @returns 载体；显式关闭传播时为 undefined。
   */
  private traceOf(): McpTraceCarrier | undefined {
    if (this.options.tracePropagation === false) return undefined;
    const configured = this.options.trace;
    if (typeof configured === 'function') return configured();
    if (configured !== undefined) return configured;
    const current = McpTraceContext.current();
    if (current !== undefined) return current;
    const existing = Logger.currentTrace();
    return existing === undefined ? McpTraceContext.root() : McpTraceContext.fromTraceId(existing);
  }
}
