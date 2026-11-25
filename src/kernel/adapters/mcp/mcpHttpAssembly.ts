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
 *
 * MRTR（M9 接线审计）：`inputRequired` 是可选注入点。缺省不装配 ⇒ 服务端不产生
 * `input_required`（旧行为，legacy 客户端不受影响）；宿主注入
 * `new McpCompositeInputHandler([...])` 即启用 2026-07-28 的输入往返回路。
 */
import type { OmniHarnessRuntime } from '../../../contracts/ports/composition/omniHarnessRuntime.ts';
import type { ToolContext } from '../../../contracts/ports/tool/tool.ts';
import { McpHttpServer } from '../../../protocols/mcp/mcpHttpServer.ts';
import type { McpHttpAssemblyOptions } from "./mcpHttpAssembly/mcpHttpAssemblyOptions.ts";
export type { McpHttpAssemblyOptions } from "./mcpHttpAssembly/mcpHttpAssemblyOptions.ts";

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
    // 门禁与本地主循环**同一个实例**（MCP-2）：`runtime.gate` 已装配审批/沙箱/计划态/
    // supervisor/RBAC；旧实现重建 `new ToolGate(approvals, sandbox, …)` 会把后三者丢掉，
    // 外部 MCP 调用因而绕过 plan mode 与角色策略。
    return new McpHttpServer(
      {
        tools,
        context,
        serverInfo: { name: 'omniharness', version: '0.1.0' },
        gate: runtime.gate,
        ...(assembly.inputRequired !== undefined
          ? { inputRequired: assembly.inputRequired }
          : {}),
        ...(assembly.skills !== undefined ? { skills: assembly.skills } : {}),
        ...(assembly.tasks !== undefined ? { tasks: assembly.tasks } : {}),
        ...(assembly.cta !== undefined ? { cta: assembly.cta } : {}),
      },
      assembly.http,
    );
  }
}
