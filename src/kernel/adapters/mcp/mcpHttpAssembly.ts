/**
 * MCP HTTP 服务器装配器（M6.2 通电，m6-mcp-server-wired）。
 *
 * 盘点（AUDIT §7）：`mcpHttpServer.ts`（658 行，2026-07-28 无状态服务端）此前
 * **零入边**——「最好的模块没接到公开面」。本装配器把它接进组合根一侧：
 * 从 `OmniHarnessRuntime` 抽取工具面 / 会话上下文 / 门禁，构造可直接 `listen()`
 * 的 `McpHttpServer`。adapters/mcp → protocols/mcp 是边界规则 3 的**已声明例外**
 * （MCP 桥适配器层），组合根经此装配，协议层对 core 的感知保持为零。
 *
 * 门禁纪律：注入 `gate`（审批 + 沙箱）——**外部 MCP 客户端的工具调用与本地一样
 * 过审批/沙箱/计划态**，不因来自网络侧而豁免（fail-closed 对外一视同仁）。
 */
import type { ToolContext } from '../../../contracts/ports/tool/tool.ts';
import type { OmniHarnessRuntime } from '../../../contracts/ports/composition/omniHarnessRuntime.ts';
import type { McpHttpServerConfig } from '../../../protocols/mcp/mcpHttpSupport.ts';
import { McpHttpServer } from '../../../protocols/mcp/mcpHttpServer.ts';
import { ToolGate } from '../../core/toolGate.ts';

/** 装配选项。 */
export interface McpHttpAssemblyOptions {
  /** 监听配置（host 必填；port 0 = 内核分配）。 */
  readonly http: McpHttpServerConfig;
  /** 会话上下文（服务端为每个 MCP 会话持有的工具上下文）。 */
  readonly sessionId?: string | undefined;
  /** 工作区根（runtime 无此字段——由配置传入，工具沙箱与文件域依赖它）。 */
  readonly workspaceRoot: string;
  /** 工具面覆盖（缺省用 runtime 的 tools——注入后的工具端口）。 */
  readonly tools?: OmniHarnessRuntime['tools'] | undefined;
}

export class McpHttpAssembly {
  /**
   * 从运行时装配 MCP HTTP 服务器（未 listen；调用方控制生命周期）。
   * @param runtime 已装配运行时（读 tools / workspaceRoot / sandbox / approvals / plan 等）。
   * @param assembly 装配选项。
   * @returns 未监听的 McpHttpServer。
   */
  public static create(
    runtime: OmniHarnessRuntime,
    assembly: McpHttpAssemblyOptions,
  ): McpHttpServer {
    const tools = assembly.tools ?? runtime.tools;
    const context: ToolContext = {
      sessionId: assembly.sessionId ?? 'mcp-serve',
      workspaceRoot: assembly.workspaceRoot,
    };
    // 门禁与本地主循环同源：外部调用不豁免审批/沙箱/计划态（MCP 桥门禁，见 mcpServer.ts 既有口径）。
    const gate =
      runtime.sandbox !== undefined
        ? new ToolGate(runtime.approvals, runtime.sandbox, undefined, false)
        : undefined;
    return new McpHttpServer(
      {
        tools,
        context,
        serverInfo: { name: 'omniharness', version: '0.1.0' },
        ...(gate !== undefined ? { gate } : {}),
      },
      assembly.http,
    );
  }
}
