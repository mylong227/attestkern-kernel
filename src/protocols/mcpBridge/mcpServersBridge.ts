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
 * const runtime = await Runtime.createRuntime(ConfigFactory.build({ ..., mcpServers }));
 * const bridge = await McpServersBridge.startFromRuntime(runtime); // 无 mcpServers 时返回 undefined
 * // ... 运行 agent ...
 * bridge?.close();
 * ```
 */
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { McpServerConfig } from '../../contracts/ports/mcp/mcpServerConfig.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolRegistryPort } from '../../contracts/ports/tool/toolRegistryPort.ts';
import { McpGateway, type McpBridgeResult } from '../mcp/mcpGateway.ts';
import type { McpServersBridgeOptions } from "./mcpServersBridge/mcpServersBridgeOptions.ts";
import { SdkPreferredMcpConnector } from './sdkPreferredMcpConnector.ts';
export type { McpServersBridgeOptions } from "./mcpServersBridge/mcpServersBridgeOptions.ts";
export type { McpServersBridgeReport } from "./mcpServersBridge/mcpServersBridgeReport.ts";

import type { McpServersBridgeReport } from "./mcpServersBridge/mcpServersBridgeReport.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';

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
    host: HostFacade,
    options: Omit<McpServersBridgeOptions, 'context'> = {},
  ): Promise<McpServersBridge> {
    const gateway = new McpGateway({
      host,
      registry,
      context,
      servers,
      connector: options.connector ?? new SdkPreferredMcpConnector({
        host,
        ...(options.ctaContext === undefined ? {} : { ctaContext: options.ctaContext }),
      }),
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
  runtime: AttestRuntime,
  options: McpServersBridgeOptions = {},
): Promise<McpServersBridge | undefined> {
  const sections = ConfigSections.view(runtime.config);
  const servers = sections.platform.mcpServers;
  if (servers === undefined || servers.length === 0) return undefined;
  const registry = runtime.tools as Partial<ToolRegistryPort>;
  if (typeof registry.register !== 'function' || typeof registry.unregister !== 'function') {
    throw new AttestError(ErrorCode.NOT_CONFIGURED, 
      `McpServersBridge.startFromRuntime 需要 runtime.tools 实现 ToolRegistryPort（register/unregister）；` +
        `请使用 ConfigFactory 的默认工具面，或把 MCP 服务器接到自己的注册表`,
    );
  }
  const context: ToolContext =
    options.context ?? {
      sessionId: 'mcp-servers',
      workspaceRoot: sections.workspace.workspaceRoot,
    };
  return McpServersBridge.start(
    servers,
    registry as ToolRegistryPort,
    context,
    McpServersBridge.hostOf(runtime),
    {
      ...(options.connector !== undefined ? { connector: options.connector } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.allowedServers !== undefined ? { allowedServers: options.allowedServers } : {}),
      ...(runtime.mcpCtaContext !== undefined ? { ctaContext: runtime.mcpCtaContext } : {}),
    },
  );
}

  /** 解析宿主能力门面：组合根必须装配（fail-closed，不退回内核实现直连）。 */
  private static hostOf(runtime: AttestRuntime): HostFacade {
    if (runtime.host === undefined) {
      throw new AttestError(
        ErrorCode.NOT_CONFIGURED,
        '宿主能力门面未装配：无法装配 MCP 服务器桥（请注入 runtime.host 或 FakeHost）',
      );
    }
    return runtime.host;
  }
}
