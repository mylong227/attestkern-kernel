/**
 * MCP 官方 SDK 服务端适配器（A1 · 协议兼容性差距闭合）。
 *
 * 通过官方 SDK 2.5 的现代服务入口提供 2026-07-28，明确拒绝旧版。
 *
 * 本适配器把 harness 的 `ToolPort` 工具集桥接为官方 SDK 的 `McpServer`：
 * - 工具发现：`ToolPort.list()` → SDK `registerTool`（inputSchema 用 JSON Schema 原样透传）；
 * - 工具执行：SDK 回调 → `ToolPort.execute()`，结果映射为 MCP content（text）；
 * - 传输：进程内 HTTP 使用 createMcpHandler.fetch；stdio 使用 serveStdio 选择并固定现代协议。
 *
 * 分层纪律：`@modelcontextprotocol/server + @modelcontextprotocol/client` 只出现在 `src/kernel/adapters/mcp/**`（D10 准入，
 * 见 dependency-allowlist.json）；内置实现用于需要 Tasks/CTA/MRTR 注入的最新版服务。
 *
 * @maturity L1 — 协议协商与工具往返由官方 SDK 双端实测；Streamable HTTP 部署形态待跨机验证
 * @maturityEvidence tests/unit/mcpSdkAdapter.test.ts
 * @maturityEvidence tests/unit/mcpServeWiring.test.ts
 */
import type { Transport } from '@modelcontextprotocol/client';
import {
Client,
StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { McpProtocol } from '../../../protocols/mcp/mcpProtocol.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import type { SdkServerInfo } from "./sdkMcpServerAdapter/sdkServerInfo.ts";
export type { InMemoryPair } from "./sdkMcpServerAdapter/inMemoryPair.ts";
export type { SdkServerInfo } from "./sdkMcpServerAdapter/sdkServerInfo.ts";

import type { InMemoryPair } from "./sdkMcpServerAdapter/inMemoryPair.ts";

/**
 * 官方 SDK 服务端适配器：把 ToolPort 工具集暴露为标准 MCP 服务器。
 * 每次 `createMcpServer()` 生成一个独立的 SDK server 实例（工具清单在创建时快照注册）。
 */
export class SdkMcpServerAdapter {
  /** 本适配器通过官方现代服务入口实际开放的协议版本。 */
  public static readonly PROTOCOL_VERSION = McpProtocol.PROTOCOL_VERSION_V2;
  /** 本适配器实际开放的协议版本。 */
  public static readonly SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
    McpProtocol.PROTOCOL_VERSION_V2,
  ];

  /**
   * SDK 是否原生支持 2026-07-28。
   *
   * 客户端与服务端均固定 SDK 2.5.0；本适配器仅开放最新版，不协商旧协议。
   * @returns 支持为 true。
   */
  public static supportsProtocol20260728(): boolean {
    return SdkMcpServerAdapter.SUPPORTED_PROTOCOL_VERSIONS.includes('2026-07-28');
  }

  /** 工具端口：工具清单与执行后端。 */
  private readonly tools: ToolPort;
  /** 服务器元数据（握手上报）。 */
  private readonly info: SdkServerInfo;
  /**
   * 工具执行上下文来源。
   *
   * 2026-12-12 CR3：宿主必须能把**声明的** `ToolContext`（workspaceRoot/delegation/ctxIsolation…）
   * 整个交给本适配器。旧实现只收一个会话 id 供给器，翻译成
   * `{ sessionId, workspaceRoot: process.cwd() }`：从非工作区目录 `mcp serve` 时，
   * 外部客户端读写的边界变成服务进程的 cwd（越过声明工作区，且丢弃委派/隔离约束）。
   * 供 `() => sessionId` 的重载仅为旧调用方保留，语义等价于「会话 id + 进程 cwd」。
   */
  private readonly contextSource: ToolContext | (() => string);

  /**
   * @param tools 工具端口（工具清单与执行后端）
   * @param info 服务器元数据
   * @param context 工具执行上下文（首选的完整形态）；旧调用方可传 `() => sessionId`
   */
  public constructor(
    tools: ToolPort,
    info: SdkServerInfo,
    context: ToolContext | (() => string) = () => 'mcp-sdk',
  ) {
    this.tools = tools;
    this.info = info;
    this.contextSource = context;
  }

  /**
   * 构建一个已注册全部 harness 工具的官方 SDK server。
   * @returns SDK McpServer 实例（尚未连接任何传输）
   */
  public createMcpServer(): McpServer {
    const server = new McpServer({ name: this.info.name, version: this.info.version }, { supportedProtocolVersions: [McpProtocol.PROTOCOL_VERSION_V2] });
    for (const def of this.tools.list()) {
      server.registerTool(
        def.name,
        {
          description: def.description,
          inputSchema: z.object(this.toZodShape(def)),
        },
        async (args: Record<string, unknown>) => this.invoke(def.name, args),
      );
    }
    return server;
  }

  /**
   * 建立进程内往返连接：SDK client 经 HTTP fetch 直连官方现代 handler，不打开套接字。
   * @returns 已连接的客户端与断开器
   */
  public async connectInMemory(): Promise<InMemoryPair> {
    const handler = createMcpHandler(() => this.createMcpServer(), { legacy: 'reject' });
    const client = new Client({ name: `${this.info.name}-client`, version: this.info.version }, { versionNegotiation: { mode: { pin: McpProtocol.PROTOCOL_VERSION_V2 } } });
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: (url, init) => handler.fetch(new Request(url, init)) });
    await client.connect(transport);
    return {
      client,
      close: async () => {
        await client.close();
        await handler.close();
      },
    };
  }

  /**
   * 连到调用方提供的官方 SDK 传输（生产形态：`mcp serve` 注入 StdioServerTransport）。
   * 与 {@link connectInMemory} 同源，只是传输由外部选择——避免宿主机为了接传输而重写注册逻辑。
   * @param transport 官方 SDK 传输（Transport 契约；由调用方构造与持有）
   * @returns 连接就绪后 resolve（协议协商由官方 SDK 接管），无载荷
   */
  public async connectTransport(transport: Transport): Promise<void> {
    // 句柄由 SDK 托管：stdio 服务端契约（宿主关 stdin ⇒ 连接与进程结束）由 serveStdio 承担，
    // 不做手写路径的 EOF 额外接线；句柄无对外消费方，丢弃不构成泄漏。
    serveStdio(() => this.createMcpServer(), { transport, legacy: 'reject' });
  }

  /**
   * 经 ToolPort 执行一次工具调用并把结果映射为 MCP content。
   * @param name 工具名
   * @param args 工具参数（SDK 已按 inputSchema 校验）
   * @returns MCP 工具结果（content text + isError 标志）
   */
  private async invoke(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    content: Array<{ type: 'text'; text: string }>;
    isError?: boolean;
  }> {
    const call: ToolCall = {
      id: `mcp-sdk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      arguments: args,
    };
    const result: ToolResult = await this.tools.execute(call, this.toolContextOf());
    const text = result.ok ? (result.output ?? '') : (result.error ?? `未知错误`);
    return {
      content: [{ type: 'text', text }],
      isError: !result.ok,
    };
  }

  /**
   * 解析本次工具调用的上下文：宿主给了完整 `ToolContext` 就原样用（只覆盖会话 id 之外什么都不丢）。
   * @returns 工具执行上下文
   */
  private toolContextOf(): ToolContext {
    if (typeof this.contextSource === 'function') {
      return { sessionId: this.contextSource(), workspaceRoot: process.cwd() };
    }
    return { ...this.contextSource };
  }

  /**
   * ToolParametersSchema（JSON Schema 形状）→ Zod RawShape（SDK registerTool 的 inputSchema 形状）。
   * 仅映射 harness 实际使用的标量/数组/对象类型；未识别类型回退为 z.unknown()（fail-soft）。
   * @param def 工具定义
   * @returns Zod RawShape 对象
   */
  private toZodShape(def: ToolDefinition): Record<string, z.ZodTypeAny> {
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const [key, raw] of Object.entries(def.parameters.properties)) {
      const spec = (raw ?? {}) as { type?: string; description?: string; items?: unknown };
      let t: z.ZodTypeAny;
      switch (spec.type) {
        case 'string':
          t = z.string();
          break;
        case 'number':
        case 'integer':
          t = z.number();
          break;
        case 'boolean':
          t = z.boolean();
          break;
        case 'array':
          t = z.array(z.unknown());
          break;
        case 'object':
          t = z.record(z.string(), z.unknown());
          break;
        default:
          t = z.unknown();
      }
      if (spec.description) t = t.describe(spec.description);
      shape[key] = def.parameters.required?.includes(key) ? t : t.optional();
    }
    return shape;
  }
}
