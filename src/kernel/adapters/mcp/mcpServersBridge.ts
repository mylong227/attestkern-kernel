/**
 * MCP 服务器桥装配（M10）：把 `config.mcpServers` 真正接到工具面。
 *
 * ## 为什么需要
 *
 * `FileConfig.mcpServers` 此前只被 `configError` 校验——内核没有任何消费者，`auth`
 * 也只校验不生效（WIRING §6 记录的缺口）。本文件补上装配点：
 *
 *  - 连接器缺省用 `SdkPreferredMcpConnector`（SDK 优先；stdio 失败回落手写 `McpConnector`，
 *    后者支持 2026-07-28 无状态协商），两者都**会读 auth 配置**生成 Authorization 头；
 *  - 经 `McpGateway` 把远端工具注册进运行时工具面（动态登记，后续回合可见）；
 *  - 单服务器失败不拖垮其余（结果里逐台如实给 error），全部失败也不抛。
 *
 * 用法（宿主启动时一次）：
 * ```ts
 * const runtime = Runtime.createRuntime(ConfigFactory.build({ ..., mcpServers }));
 * const bridge = await McpServersBridge.startFromRuntime(runtime); // 无 mcpServers 时返回 undefined
 * // ... 运行 agent ...
 * bridge?.close();
 * ```
 */
import type { ToolContext } from '../../../contracts/ports/tool/tool.ts';
import type { OmniHarnessRuntime } from '../../../contracts/ports/composition/omniHarnessRuntime.ts';
import type { ToolRegistryPort } from '../../../contracts/ports/tool/toolRegistryPort.ts';
import type { McpConnectorPort } from '../../../contracts/ports/mcp/mcpConnectorPort.ts';
import type { McpServerConfig } from '../../../contracts/ports/mcp/mcpServerConfig.ts';
import { McpGateway, type McpBridgeResult } from '../../../protocols/mcp/mcpGateway.ts';
import { SdkPreferredMcpConnector } from './sdkPreferredMcpConnector.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 桥接选项。 */
export interface McpServersBridgeOptions {
  /** 连接器覆盖（测试注入假连接器；缺省 SDK 优先/手写回退连接器——支持远端 url + auth + v2 协商）。 */
  readonly connector?: McpConnectorPort | undefined;
  /** 每服务器连接/请求超时（毫秒）。 */
  readonly timeoutMs?: number | undefined;
  /** 允许的服务器白名单（fail-closed；缺省读环境变量/全允许）。 */
  readonly allowedServers?: readonly string[] | undefined;
  /** 工具上下文（缺省 `{sessionId:'mcp-servers', workspaceRoot: runtime.config.workspaceRoot}`）。 */
  readonly context?: ToolContext | undefined;
}

/** 桥接结果（逐服务器 + 已注册的本地工具名）。 */
export interface McpServersBridgeReport {
  readonly servers: readonly McpBridgeResult[];
  readonly tools: readonly string[];
}

/**
 * MCP 服务器桥句柄：`close()` 关闭全部连接并反注册工具。
 */
export class McpServersBridge {
  private constructor(
    private readonly gateway: McpGateway,
    private readonly report: McpServersBridgeReport,
  ) {}

  /**
   * 连接全部服务器并把工具注册进 `registry`。
   * @param servers 服务器配置（来自 `config.mcpServers`）。
   * @param registry 运行时工具注册表（`runtime.tools` 需实现 register/unregister）。
   * @param context 工具上下文。
   * @param options 连接器/超时/白名单覆盖。
   * @returns 桥句柄（含逐服务器结果）。
   */
  public static async start(
    servers: readonly McpServerConfig[],
    registry: ToolRegistryPort,
    context: ToolContext,
    options: Omit<McpServersBridgeOptions, 'context'> = {},
  ): Promise<McpServersBridge> {
    const gateway = new McpGateway({
      registry,
      context,
      servers,
      connector: options.connector ?? new SdkPreferredMcpConnector(),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.allowedServers !== undefined ? { allowedServers: options.allowedServers } : {}),
    });
    const results = await gateway.connectAll();
    return new McpServersBridge(gateway, { servers: results, tools: gateway.bridgedTools() });
  }

  /** 逐服务器桥接结果（失败在 error 字段，不抛）。 */
  public results(): readonly McpBridgeResult[] {
    return this.report.servers;
  }

  /** 已注册进本地工具面的工具名（含服务器前缀）。 */
  public tools(): readonly string[] {
    return this.report.tools;
  }

  /** 关闭全部连接并反注册工具（幂等）。 */
  public close(): void {
    this.gateway.close();
  }
/**
 * 从运行时装配 MCP 服务器桥（消费 `runtime.config.mcpServers`）。
 *
 * 无配置（undefined/空数组）时返回 undefined——零配置零开销，不构造连接器。
 * @param runtime 已装配运行时。
 * @param options 连接器/超时/白名单/上下文覆盖。
 * @returns 桥句柄；未配置服务器时为 undefined。
 * @throws Error `runtime.tools` 未实现动态注册面（无法把远端工具接进工具面）。
 */
  public static async startFromRuntime(
  runtime: OmniHarnessRuntime,
  options: McpServersBridgeOptions = {},
): Promise<McpServersBridge | undefined> {
  const servers = runtime.config.mcpServers;
  if (servers === undefined || servers.length === 0) return undefined;
  const registry = runtime.tools as Partial<ToolRegistryPort>;
  if (typeof registry.register !== 'function' || typeof registry.unregister !== 'function') {
    throw new Error(
      KernelTexts.get('mcpServersBridge.startFromRuntime.error.1') +
        KernelTexts.get('mcpServersBridge.startFromRuntime.error.2'),
    );
  }
  const context: ToolContext =
    options.context ?? {
      sessionId: 'mcp-servers',
      workspaceRoot: runtime.config.workspaceRoot,
    };
  return McpServersBridge.start(servers, registry as ToolRegistryPort, context, {
    ...(options.connector !== undefined ? { connector: options.connector } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.allowedServers !== undefined ? { allowedServers: options.allowedServers } : {}),
  });
}
}
