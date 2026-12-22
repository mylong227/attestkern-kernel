/**
 * 官方 SDK MCP 连接器（真实实现）：按服务器配置选择传输并完成握手。
 *
 * ## 两种形态
 *
 * - **stdio**（`command`）：`StdioClientTransport` spawn 本地子进程；
 * - **远端 url**（http/https）：优先 `StreamableHTTPClientTransport`（现行标准），
 *   失败回落 `SSEClientTransport`（大量存量服务器仍是 SSE-only）——回落**如实记录**，
 *   绝不静默。
 *
 * 手写 `McpConnector`（src/mcp）只会 spawn stdio，远端 url 完全缺位——这正是
 * 客户端方向迁官方 SDK 的能力增量（allowlist @modelcontextprotocol/server + @modelcontextprotocol/client 条目 ②）。
 */
import type { Transport } from '@modelcontextprotocol/client';
import { SSEClientTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { StdioServerParameters } from '@modelcontextprotocol/client/stdio';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { McpConnectionHandle, McpConnectorPort } from '../../contracts/ports/mcp/mcpConnectorPort.ts';
import type { McpServerConfig } from '../../contracts/ports/mcp/mcpServerConfig.ts';
import { McpAuthProvider } from '../mcp/mcpAuthProvider.ts';
import { NoopMcpCtaContext } from '../../contracts/ports/mcp/noopMcpCtaContext.ts';
import { NoopHostLogger } from '../../contracts/ports/host/noopHostLogger.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { SdkMcpClientAdapter, type SdkMcpClientOptions } from './sdkMcpClientAdapter.ts';
import type { SdkMcpConnectorOptions } from "./sdkMcpConnector/sdkMcpConnectorOptions.ts";
export type { SdkMcpConnectorDeps } from "./sdkMcpConnector/sdkMcpConnectorDeps.ts";
export type { SdkMcpConnectorOptions } from "./sdkMcpConnector/sdkMcpConnectorOptions.ts";

import type { SdkMcpConnectorDeps } from "./sdkMcpConnector/sdkMcpConnectorDeps.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * 官方 SDK MCP 连接器：stdio / 远端 url 二形态，握手失败抛错并关闭底层资源。
 */
export class SdkMcpConnector implements McpConnectorPort {
  private readonly auth = new McpAuthProvider();
  /** 缺省客户端元数据。 */
  private static readonly DEFAULT_CLIENT = { name: 'attestkern', version: '0.1.0' };

  /**
   * @param options 客户端元数据（缺省 attestkern）。
   * @param deps 传输工厂注入缝（缺省全走官方 SDK 传输）。
   */
  public constructor(
    private readonly options: SdkMcpConnectorOptions = {},
    private readonly deps: SdkMcpConnectorDeps = {},
  ) {}

  /**
   * 建立连接（握手成功返回，失败关闭底层资源并抛出）。
   *
   * @param server 服务器配置（stdio 给 command/args/env/cwd；远端给 url）。
   * @param timeoutMs 每请求超时（毫秒；缺省由 SDK 决定）。
   * @returns 连接句柄（client + init 信息 + close）。
   */
  public async connect(
    server: McpServerConfig,
    timeoutMs?: number | undefined,
  ): Promise<McpConnectionHandle> {
    const ctaContext = this.deps.ctaContext ?? new NoopMcpCtaContext();
    const clientOptions: SdkMcpClientOptions = {
      clientName: this.options.clientName ?? SdkMcpConnector.DEFAULT_CLIENT.name,
      clientVersion: this.options.clientVersion ?? SdkMcpConnector.DEFAULT_CLIENT.version,
      timeoutMs,
      ctaContext,
      ...(this.deps.host !== undefined ? { host: this.deps.host } : {}),
    };
    if (server.url !== undefined) {
      const headers = await this.auth.headersOf(
        server,
        this.deps.host?.env.current() ?? {},
        undefined,
        undefined,
        this.deps.host?.log ?? new NoopHostLogger(),
      );
      return await SdkMcpConnector.connectRemote(server, clientOptions, this.deps, headers);
    }
    return await SdkMcpConnector.connectStdio(server, clientOptions, this.deps);
  }

  /**
   * stdio 形态：spawn 本地子进程并握手。
   *
   * @param server 服务器配置（必须含 command）。
   * @param clientOptions 客户端选项。
   * @param deps 传输工厂注入缝（缺省用 `StdioClientTransport`）。
   * @returns 连接句柄。
   */
  private static async connectStdio(
    server: McpServerConfig,
    clientOptions: SdkMcpClientOptions,
    deps: SdkMcpConnectorDeps,
  ): Promise<McpConnectionHandle> {
    if (server.command === undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `MCP 服务器 "${String(server.name)}" 缺 command（stdio 形态必填）`);
    }
    // exactOptionalPropertyTypes：可选字段只在有值时写入，不显式塞 undefined。
    const parameters: StdioServerParameters = { command: server.command };
    if (server.args !== undefined) {
      parameters.args = [...server.args];
    }
    if (server.env !== undefined) {
      parameters.env = { ...server.env };
    }
    if (server.cwd !== undefined) {
      parameters.cwd = server.cwd;
    }
    const createTransport = deps.createStdioTransport;
    const transport: Transport =
      createTransport === undefined
        ? new StdioClientTransport(parameters)
        : createTransport(parameters);
    try {
      const client = await SdkMcpClientAdapter.connect(transport, clientOptions);
      const info = await client.initialize();
      return {
        client,
        info,
        close: () => {
          client.close();
          void transport.close();
        },
      };
    } catch (error) {
      await transport.close().catch(() => undefined);
      throw error;
    }
  }

  /**
   * 远端形态：Streamable HTTP 优先，失败回落 SSE（回落如实记录日志）。
   *
   * @param server 服务器配置（必须含 http/https url）。
   * @param clientOptions 客户端选项。
   * @param deps 传输工厂注入缝（缺省用官方 HTTP / SSE 传输）。
   * @returns 连接句柄。
   */
  private static async connectRemote(
    server: McpServerConfig,
    clientOptions: SdkMcpClientOptions,
    deps: SdkMcpConnectorDeps,
    headers: Record<string, string>,
  ): Promise<McpConnectionHandle> {
    const url = server.url;
    // connect() 仅在 url !== undefined 时进入远端形态，故 `url ?? ''` / `url ?? 缺失` 的兜底不可达。
    /* v8 ignore next 4 */
    if (!/^https?:\/\//i.test(url ?? '')) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        `MCP 服务器 "${String(server.name)}" 的 url 必须是 http/https（实际: ${String(url ?? `缺失`)}）`,
      );
    }
    const target = new URL(url as string);
    // CR P2：URL 内嵌凭据会进 SDK 传输日志/错误消息；密钥应走 headers。
    if (target.username !== '' || target.password !== '') {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `MCP 服务器 "${String(server.name)}" 的 url 不得内嵌凭据（请走 headers 配置）`);
    }
    const createHttp = deps.createStreamableHttpTransport;
    const createSse = deps.createSseTransport;
    // 阶段3步骤3.4-c3-e：fetch 从注入的端口取，绑定实例后与 clientOptions 里同一端口共享 storage。
    const ctaPort = deps.ctaContext ?? new NoopMcpCtaContext();
    const ctaFetch = ctaPort.fetch.bind(ctaPort);
    try {
      return await SdkMcpConnector.connectWith(
        // SDK 自身的 StreamableHTTP 类型在 exactOptionalPropertyTypes 下与 Transport 接口
        // 存在已知的属性型变摩擦（sessionId: string | undefined vs sessionId?: string），
        // 与运行时行为无关，此处按官方继承关系显式收口。
        createHttp === undefined
          ? () =>
              new StreamableHTTPClientTransport(target, {
                requestInit: { headers },
                fetch: ctaFetch,
              }) as unknown as Transport
          : () => createHttp(target, headers),
        clientOptions,
      );
    } catch (streamableError) {
      (deps.host?.log ?? new NoopHostLogger()).info('mcp.sdk.remote.fallback_sse', {
        server: server.name,
        reason:
          ErrorMessage.of(streamableError),
      });
      return await SdkMcpConnector.connectWith(
        createSse === undefined
          ? () =>
              new SSEClientTransport(target, {
                requestInit: { headers },
                fetch: ctaFetch,
              }) as unknown as Transport
          : () => createSse(target, headers),
        clientOptions,
      );
    }
  }

  /**
   * 用给定传输工厂建立并握手（失败关闭底层资源后原样抛出）。
   *
   * @param createTransport 传输工厂（每次调用给全新实例，避免重连复用脏传输）。
   * @param clientOptions 客户端选项。
   * @returns 连接句柄。
   */
  private static async connectWith(
    createTransport: () => Transport,
    clientOptions: SdkMcpClientOptions,
  ): Promise<McpConnectionHandle> {
    const transport = createTransport();
    try {
      const client = await SdkMcpClientAdapter.connect(transport, clientOptions);
      const info = await client.initialize();
      return {
        client,
        info,
        close: () => {
          client.close();
          void transport.close();
        },
      };
    } catch (error) {
      await transport.close().catch(() => undefined);
      throw error;
    }
  }
}
