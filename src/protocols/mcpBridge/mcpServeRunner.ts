/**
 * MCP serve 装配器（McpServeRunner）——让 `attestkern mcp serve` 在**不假装支持**的前提下
 * 选择实际能服务 2026-07-28 的实现。
 *
 * 事故口径（2026-09-19 入口可达性审计）：`src/protocols/mcpBridge/sdkMcpServerAdapter.ts` 写了、有单测，
 * 却没有任何生产接线点——`mcp serve` 一直只用手写 `src/protocols/mcp/*`，官方 SDK 的协议协商能力从未上线。
 *
 * 2026-07-28 的选择纪律（**绝不静默**）：
 *   1. 官方 SDK 2.5 通过 serveStdio 提供现代协议，不能直接连接旧传输入口；
 *   2. `auto`（默认）：SDK 支持 2026-07-28 才走 SDK，否则走内置最新版实现，
 *      并把「SDK 实际版本 + 回落原因」打到 stderr；
 *   3. 显式 `ATTESTKERN_MCP_SERVE_PROTOCOL=sdk` 仍要求现代服务能力，旧 SDK 由内置最新版实现接管；
 *   4. 显式 `v2`：强制内置实现（即使 SDK 将来支持）；
 *   5. SDK 不可用/起不来：回落内置实现，并打印原因（fail-soft，但不静默）。
 *
 * 门禁不因换实现而丢失：SDK 路径的工具端口先经 {@link GatedToolPort} 包装，审批 + 沙箱语义与手写一致。
 */
import { createInterface } from 'node:readline';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import { McpProtocol } from '../mcp/mcpProtocol.ts';
import { McpServer } from '../mcp/mcpServer.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { GatedToolPort, type ToolGateLike } from './gatedToolPort.ts';
import { mcpSdkProbe, type McpSdkProbeResult } from './mcpSdkProbe.ts';
import { SdkMcpServerAdapter, type SdkServerInfo } from './sdkMcpServerAdapter.ts';
import type { McpServeProtocolChoice } from "./mcpServeRunner/mcpServeProtocolChoice.ts";
export type { McpServeDeps } from "./mcpServeRunner/mcpServeDeps.ts";
export type { McpServeOptions } from "./mcpServeRunner/mcpServeOptions.ts";
export type { McpServeProtocolChoice } from "./mcpServeRunner/mcpServeProtocolChoice.ts";
export type { McpServeResult } from "./mcpServeRunner/mcpServeResult.ts";
export type { SdkMcpServerFactory } from "./mcpServeRunner/sdkMcpServerFactory.ts";

import type { McpServeOptions } from "./mcpServeRunner/mcpServeOptions.ts";
import type { McpServeDeps } from "./mcpServeRunner/mcpServeDeps.ts";
import type { McpServeResult } from "./mcpServeRunner/mcpServeResult.ts";

/**
 * MCP serve 装配器：探测 → 选择实现 → 起服务（常驻）。
 */
export class McpServeRunner {
  /** 缺省元数据（未提供时与手写实现的历史缺省一致）。 */
  private static readonly DEFAULT_INFO: SdkServerInfo = { name: 'attestkern', version: '0.1.0' };
  /** 内置实现仅开放最新版。 */
  private static readonly CUSTOM_V2_VERSIONS: readonly string[] = [
    ...McpProtocol.SUPPORTED_VERSIONS,
  ];
  /** 依赖（探测 / 两套启动器 / 输出）。 */
  private readonly deps: McpServeDeps;
  /** 宿主能力门面（阶段3步骤3.4-c3-f）：env / 日志 / 内置 server 构造的统一边。 */
  private readonly host: HostFacade;
  /** 提示输出通道。 */
  private readonly write: (text: string) => void;

  /**
   * @param deps 探测与启动器（均可缺省，缺省走真实 SDK / stdio）
   */
  public constructor(deps: McpServeDeps = {}) {
    this.deps = deps;
    this.host = McpServeRunner.hostOf(deps.host);
    this.write = deps.write ?? ((text) => process.stderr.write(text));
  }

  /**
   * 宿主能力门面必填（fail-closed）：协议层不再直连 `KernelEnv`/`log` 实现，缺门面时拒绝构造。
   * @param host 注入的门面（缺省 undefined）。
   * @returns 已确认存在的门面。
   */
  private static hostOf(host: HostFacade | undefined): HostFacade {
    if (host === undefined) {
      throw new AttestError(
        ErrorCode.NOT_CONFIGURED,
        `宿主能力门面未装配：McpServeRunner 需要 host（env/日志/内置 server），` +
          `请经 deps.host 注入（组合根传 DefaultHostFacade，测试传 FakeHost）`,
      );
    }
    return host;
  }

  /**
   * 启动 MCP 服务（stdio）：按协议能力选择 SDK / 内置 custom-v2，永不静默降级。
   * @param options serve 选项（工具集 / 上下文 / 门禁 / 元数据 / 协议偏好 / MRTR handler）
   * @param onSelect 模式选择回调（如实上报实现与**实际协议版本**）
   * @returns 永不 resolve 的 Promise（常驻服务）
   */
  public async run(
    options: McpServeOptions,
    onSelect: (result: McpServeResult) => void,
  ): Promise<number> {
    // fail-closed（2026-12-11）：门禁是必填项，运行期缺失一律拒绝起服务——绝不静默直通。
    // 类型层已不可表达缺省，这里挡住 JS 调用方 / `as` 强转绕过类型的情况。
    McpServeRunner.requireGate(options);
    const choice = this.choiceOf(options.protocol);
    const probe = await (this.deps.probe ?? mcpSdkProbe.check)();
    if (!probe.available) {
      onSelect({
        mode: 'fallback',
        detail: probe.reason ?? `未知原因`,
        protocolVersions: McpServeRunner.CUSTOM_V2_VERSIONS,
      });
      this.write(
        `[attestkern] MCP SDK 不可用（${String(probe.reason ?? `未知原因`)}），` +
          `回落内置实现（协议 ${String(McpServeRunner.versionList())}）\n`,
      );
      return this.runFallback(options);
    }
    const requiresCustom = McpServeRunner.requiresCustomV2(options);
    if (
      choice === 'v2' ||
      !McpServeRunner.supportsModern(probe) ||
      requiresCustom
    ) {
      return this.runCustomV2(options, probe, onSelect);
    }
    try {
      await this.serveSdk(options);
    } catch (error) {
      const reason = ErrorMessage.of(error);
      onSelect({
        mode: 'fallback',
        detail: `SDK 启动失败: ${String(reason)}`,
        protocolVersions: McpServeRunner.CUSTOM_V2_VERSIONS,
      });
      this.write(
        `[attestkern] MCP SDK 启动失败（${String(reason)}），回落内置实现` +
          `（协议 ${String(McpServeRunner.versionList())}）\n`,
      );
      return this.runFallback(options);
    }
    const actual = McpServeRunner.actualSdkVersions(probe);
    onSelect({
      mode: 'sdk',
      detail: `官方 SDK ${String(probe.version ?? `未知版本`)}（实际协议 ${String(actual.join(', '))}）`,
      protocolVersions: actual,
    });
    this.write(
      `[attestkern] MCP 服务器使用官方 SDK 适配器（${String(probe.version ?? `未知版本`)}），` +
        `实际协议版本：${String(actual.join(', '))}；stdio 传输\n`,
    );
    return new Promise(() => undefined);
  }

  /**
   * 内置 custom-v2 路径：最新版服务器，并打印选择原因。
   * @param options serve 选项
   * @param probe SDK 探测结果（用于说明 SDK 实际版本）
   * @param onSelect 模式上报
   * @returns 永不 resolve 的 Promise（常驻服务）
   */
  private runCustomV2(
    options: McpServeOptions,
    probe: McpSdkProbeResult,
    onSelect: (result: McpServeResult) => void,
  ): Promise<number> {
    const sdkVersion = probe.protocolVersion ?? probe.version ?? `未知版本`;
    const detail = McpServeRunner.supportsModern(probe)
      ? '按功能配置选择内置 2026-07-28 实现'
      : `官方 SDK ${String(probe.version ?? `未知版本`)} 实际协议 ${String(sdkVersion)}，原生不含 2026-07-28；改用内置最新版实现`;
    onSelect({
      mode: 'custom-v2',
      detail,
      protocolVersions: McpServeRunner.CUSTOM_V2_VERSIONS,
    });
    this.write(
      `[attestkern] ${String(detail)}（实际协议 ${String(McpServeRunner.versionList())}）；` +
        `未声称 SDK 提供 2026-07-28\n`,
    );
    return this.runFallback(options);
  }

  /**
   * SDK 路径：门禁包装后的工具端口 → 官方 SDK McpServer（stdio）。
   * @param options serve 选项
   * @returns 连接就绪后 resolve（常驻由调用方的永不 resolve Promise 保证）
   */
  private async serveSdk(options: McpServeOptions): Promise<void> {
    // 门禁必填：外部 MCP 客户端的每次工具调用都必须先过同一条审批 + 沙箱链。
    const tools: ToolPort = new GatedToolPort(options.tools, options.gate);
    const info = options.serverInfo ?? McpServeRunner.DEFAULT_INFO;
    const starter = this.deps.createSdkServer;
    if (starter !== undefined) {
      await starter(tools, info, options.context.sessionId);
      return;
    }
    const { StdioServerTransport } = await import('@modelcontextprotocol/server/stdio');
    // 2026-12-12 CR3：整份上下文下传（旧实现只传会话 id，适配器再拿 `process.cwd()` 补
    // workspaceRoot ⇒ 外部客户端绕过声明工作区，且委派/隔离约束静默失效）。
    await new SdkMcpServerAdapter(tools, info, options.context).connectTransport(
      new StdioServerTransport(),
    );
  }

  /**
   * 内置/回退路径：手写 MCP 服务器（stdio 行式传输）。
   * @param options serve 选项
   * @returns 永不 resolve 的 Promise（常驻服务）
   */
  private runFallback(options: McpServeOptions): Promise<number> {
    // 门禁不因实现切换而丢失（MCP-1）：调用方通常只传 `gate`（给 SDK 路径用），
    // 回退路径若只读 `fallbackGate` 就会把审批/沙箱整个丢掉。缺省把 `gate` 提为回退门禁。
    const normalized: McpServeOptions = {
      ...options,
      fallbackGate: options.fallbackGate ?? options.gate,
    };
    const factory = this.deps.createFallbackServer;
    if (factory !== undefined) {
      factory(normalized);
      return new Promise(() => undefined);
    }
    const transport = this.host.transports.line(
      (onLine) => {
        const readline = createInterface({ input: process.stdin, crlfDelay: Infinity });
        readline.on('line', onLine);
      },
      (line) => process.stdout.write(`${line}\n`),
      // 2026-11-13 二轮审查 P2：EOF 接线——宿主关闭 stdin 即服务生命周期结束
      //（stdio 服务端契约）；旧实现 EOF 后进程静默滞留，挂起请求等满超时窗口。
      (onClose) => {
        if (process.stdin.readable) {
          process.stdin.on('end', onClose);
          process.stdin.on('close', onClose);
        }
      },
    );
    transport.setOnAllClientsGone?.(() => {
      this.host.log.info('mcp.serve.eof', {});
      // stdio 服务端：对端死了就收场（挂起请求随进程退出被终结，不需要逐个结算）。
      process.exit(0);
    });
    new McpServer({
      host: this.host,
      transport,
      tools: normalized.fallbackTools ?? normalized.tools,
      context: normalized.context,
      gate: normalized.fallbackGate,
      serverInfo: normalized.serverInfo ?? McpServeRunner.DEFAULT_INFO,
      ...(normalized.inputRequired !== undefined ? { inputRequired: normalized.inputRequired } : {}),
      ...(normalized.skills !== undefined ? { skills: normalized.skills } : {}),
      ...(normalized.tasks !== undefined ? { tasks: normalized.tasks } : {}),
      ...(normalized.cta !== undefined ? { cta: normalized.cta } : {}),
    });
    return new Promise(() => undefined);
  }

  /**
   * 校验 serve 选项里的门禁存在（运行期 fail-closed 兜底）。
   *
   * 类型上 `McpServeOptions.gate` 已是必填；本方法只挡「JS 调用方 / 显式 `as` 绕过类型」这条
   * 运行期缺口。缺门禁绝不降级为直通——外部 MCP 客户端会整条绕过审批 + 沙箱。
   * @param options serve 选项。
   * @returns 已确认存在的门禁。
   * @throws AttestError(`CONFIG_ERROR`) 未提供门禁时。
   */
  private static requireGate(options: McpServeOptions): ToolGateLike {
    const gate: ToolGateLike | undefined = options.gate;
    if (gate === undefined) {
      throw new AttestError(
        ErrorCode.CONFIG_ERROR,
        `mcp serve 缺少门禁（gate）：拒绝以直通模式发布工具端口——外部 MCP 客户端的调用会绕过` +
          `审批/沙箱/计划态。修正方式：把 runtime.gate（或等价 ToolGatePort 实现）传给 McpServeRunner.run 的 gate 选项`,
      );
    }
    return gate;
  }

  /**
   * 协议偏好：选项优先，其次 `ATTESTKERN_MCP_SERVE_PROTOCOL`，缺省 auto。
   * @param explicit 选项值。
   * @returns 协议选择。
   */
  /**
   * 是否必须走内置 v2 实现：SDK 路径不实现 Skills/Tasks/CTA/MRTR 注入，静默走 SDK 会丢功能。
   * @param options serve 选项。
   * @returns 需要内置实现时为 true。
   */
  private static requiresCustomV2(options: McpServeOptions): boolean {
    return (
      options.skills !== undefined ||
      options.tasks !== undefined ||
      options.cta !== undefined ||
      options.inputRequired !== undefined
    );
  }

  private choiceOf(explicit: McpServeProtocolChoice | undefined): McpServeProtocolChoice {
    if (explicit !== undefined) return explicit;
    const raw = this.host.env.raw(ENV.mcpServeProtocol)?.trim().toLowerCase();
    return raw === 'sdk' || raw === 'v2' ? raw : 'auto';
  }

  /**
   * SDK 是否原生支持 2026-07-28。
   * @param probe 探测结果。
   * @returns 支持为 true。
   */
  private static supportsModern(probe: McpSdkProbeResult): boolean {
    return (
      probe.supports20260728 === true ||
      probe.protocolVersion === McpProtocol.PROTOCOL_VERSION_V2 ||
      probe.supportedProtocolVersions?.includes(McpProtocol.PROTOCOL_VERSION_V2) === true
    );
  }

  /**
   * SDK 实际对外版本列表（优先 supported 列表，其次 current，最后「未知」）。
   * @param probe 探测结果。
   * @returns 版本列表。
   */
  private static actualSdkVersions(probe: McpSdkProbeResult): readonly string[] {
    if (
      probe.supportedProtocolVersions !== undefined &&
      probe.supportedProtocolVersions.length > 0
    ) {
      return probe.supportedProtocolVersions.filter((version) => version === McpProtocol.PROTOCOL_VERSION_V2);
    }
    return [probe.protocolVersion ?? 'unknown'];
  }

  /**
   * 版本列表文案。
   * @returns 逗号分隔版本。
   */
  private static versionList(): string {
    return McpServeRunner.CUSTOM_V2_VERSIONS.join(', ');
  }
}
