/**
 * MCP HTTP 服务器装配器（M6.2 通电，m6-mcp-server-wired）。
 *
 * 盘点（AUDIT §7）：`mcpHttpServer.ts`（658 行，2026-07-28 无状态服务端）此前
 * **零入边**——「最好的模块没接到公开面」。本装配器把它接进组合根一侧：
 * 从 `AttestRuntime` 抽取工具面 / 会话上下文 / 门禁，构造可直接 `listen()`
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
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { McpToolObserverPort } from '../../contracts/ports/mcp/mcpToolObserverPort.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import { McpHttpServer } from '../mcp/mcpHttpServer.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { McpHttpAssemblyOptions } from "./mcpHttpAssembly/mcpHttpAssemblyOptions.ts";
export type { McpHttpAssemblyOptions } from "./mcpHttpAssembly/mcpHttpAssemblyOptions.ts";

/** MCP HTTP 服务器装配器：从运行时抽工具面/上下文/门禁，并接上审计观察者。 */
export class McpHttpAssembly {
  /**
   * 从运行时装配 MCP HTTP 服务器（未 listen；调用方控制生命周期）。
   *
   * R4/p03-4：外部客户端调用的工具执行必须与本地回合一样留痕。缺省用 runtime 的事件端口
   * 自建伪会话观察者（`tool_call`/`tool_result` + 审计链 decision）；`toolObserver:false`
   * 可显式关回旧的无痕行为，注入端口则完全接管。
   * @param runtime 已装配运行时（读 tools / workspaceRoot / sandbox / approvals / plan 等）。
   * @param assembly 装配选项。
   * @returns 未监听的 McpHttpServer。
   */
  public static create(
    runtime: AttestRuntime,
    assembly: McpHttpAssemblyOptions,
  ): McpHttpServer {
    const tools = assembly.tools ?? runtime.tools;
    const sessionId = assembly.sessionId ?? 'mcp-serve';
    const context: ToolContext = {
      sessionId,
      workspaceRoot: assembly.workspaceRoot,
    };
    const toolObserver = McpHttpAssembly.toolObserverOf(runtime, sessionId, assembly.toolObserver);
    const host = McpHttpAssembly.hostOf(runtime);
    // 门禁与本地主循环**同一个实例**（MCP-2）：`runtime.gate` 已装配审批/沙箱/计划态/
    // supervisor/RBAC；旧实现重建 `new ToolGate(approvals, sandbox, …)` 会把后三者丢掉，
    // 外部 MCP 调用因而绕过 plan mode 与角色策略。
    return new McpHttpServer(
      {
        tools,
        context,
        serverInfo: { name: 'attestkern', version: '0.1.0' },
        gate: runtime.gate,
        resources: assembly.resources,
        prompts: assembly.prompts,
        completions: assembly.completions,
        toolContent: assembly.toolContent,
        ...(toolObserver !== undefined ? { toolObserver } : {}),
        ...(assembly.inputRequired !== undefined
          ? { inputRequired: assembly.inputRequired }
          : {}),
        ...(assembly.skills !== undefined ? { skills: assembly.skills } : {}),
        ...(assembly.tasks !== undefined ? { tasks: assembly.tasks } : {}),
        ...(assembly.cta !== undefined ? { cta: assembly.cta } : {}),
      },
      assembly.http,
      host,
    );
  }

  /**
   * 解析宿主能力门面：组合根必须装配（fail-closed）。
   *
   * 直接构造 AttestRuntime 的测试夹具可显式注入 fake host；缺宿主能力时拒绝构造 MCP 服务端，
   * 不静默退回内核实现重新打开「协议层直插 kernel」的侧门。
   */
  private static hostOf(runtime: AttestRuntime): HostFacade {
    if (runtime.host === undefined) {
      throw new AttestError(
        ErrorCode.NOT_CONFIGURED,
        '宿主能力门面未装配：无法构造 MCP HTTP 服务端（请注入 runtime.host 或 FakeHost）',
      );
    }
    return runtime.host;
  }

  /**
   * 解析观察者：注入端口原样用；显式 `false` 关闭；缺省按 runtime 配置自建。
   *
   * 自建口径与「一次接入缺省开启执行前审计决策记录」一致（`auditRecords !== false` 即写
   * 审计链）；事件始终走 `runtime.events`（面板/追踪端口据此看到外部调用）。
   * @param runtime 运行时（取事件端口与审计开关）。
   * @param sessionId 伪会话 id。
   * @param injected 装配选项里的观察者。
   * @returns 观察者；显式关闭时为 undefined。
   */
  private static toolObserverOf(
    runtime: AttestRuntime,
    sessionId: string,
    injected: McpHttpAssemblyOptions['toolObserver'],
  ): McpToolObserverPort | undefined {
    if (injected === false) return undefined;
    if (injected !== undefined) return injected;
    // 缺省路径要写审计链，必须经组合根注入的工厂构造；缺工厂时 fail-closed（ADR-006），
    // 不静默退回无痕行为重新打开「外部调用不进审计链」的侧门。
    const factory = runtime.mcpToolObserverFactory;
    if (factory === undefined) {
      throw new AttestError(
        ErrorCode.NOT_CONFIGURED,
        'MCP 会话审计观察者工厂未装配：无法在缺省路径接进会话事件流与审计链（显式传 toolObserver:false 可关闭）',
      );
    }
    return factory.create({
      sessionId,
      events: runtime.events,
      // 配置里没写 `auditRecords` 时按开启处理（P0 AAT 缺省口径；显式 false 才关）。
      auditRecords: ConfigSections.of(runtime.config, 'workspace').auditRecords !== false,
    });
  }
}
