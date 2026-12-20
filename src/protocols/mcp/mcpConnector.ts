import type { McpConnectorPort } from '../../contracts/ports/mcp/mcpConnectorPort.ts';
import type { McpServerConfig } from '../../contracts/ports/mcp/mcpServerConfig.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import type { McpConnection } from "./mcpConnector/mcpConnection.ts";
import { McpProtocolNegotiator } from './mcpProtocolNegotiator.ts';
import { McpProtocol } from './mcpProtocol.ts';
import { McpStatelessClient } from './mcpStatelessClient.ts';
import { McpMrtrResumeBridge } from './mcpMrtrResumeBridge.ts';
import { McpStdioTransport } from './mcpStdioTransport.ts';
export type { McpConnection } from "./mcpConnector/mcpConnection.ts";
export type { McpConnectorOptions } from "./mcpConnector/mcpConnectorOptions.ts";

import type { McpConnectorOptions } from "./mcpConnector/mcpConnectorOptions.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * @beta
 * MCP 连接器：启动外部服务器 → 握手 → 返回可用客户端（启动失败即抛错）。
 *
 * 2026-10-02 起实现 ports 层 {@link McpConnectorPort}，并支持**两种服务器形态**：
 * - stdio（`command`）：本类原有的 spawn 路径，行为不变；
 * - 远端 `url`（http/https）：**本手写实现不支持**——显式抛可行动错误
 *   （官方 SDK 连接器 src/protocols/mcpBridge 才具备该能力），绝不静默 spawn 空命令。
 *
 * 无状态连接逻辑以实例方法暴露，由组合根单例 `mcpConnector` 统一装配。
 */
export class McpConnector implements McpConnectorPort {
  /** 宿主能力门面（阶段3步骤3.4-c3-g）：env / 传输 / trace 经此注入。 */
  private readonly host: HostFacade;
  /** stdio 传输启动器（由组合根注入的 host 构造，取代模块级单例）。 */
  private readonly stdio: McpStdioTransport;

  /** @param host 宿主能力门面（组合根从 runtime.host 注入）。 */
  public constructor(host: HostFacade) {
    this.host = host;
    this.stdio = new McpStdioTransport(host);
  }

  /**
   * server 是否在允许清单内（SEC-04）。
   *
   * `ATTESTKERN_MCP_ALLOWLIST` 为空/未设 ⇒ 不启用白名单（兼容既有配置）；设置后只允许
   * 逗号分隔的 server 名，未登记一律拒连（fail-closed，而不是“先连上再问”）。
   * 两个环境变量名是历史分叉（连接器用前者、网关用后者）：2026-10-21 起**互为回退**，
   * 避免「只设了一个名字，另一条路径不生效」。
   * @param name server 名。
   * @param env 环境变量（测试可注入）。
   * @returns 允许时为 true。
   */
  public isAllowed(name: string, env: NodeJS.ProcessEnv = this.host.env.current()): boolean {
    const raw = env[ENV.mcpAllowlist];
    if (raw === undefined || raw.trim() === '') return true;
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '')
      .includes(name);
  }

  /**
   * 建立连接（握手成功返回，失败关闭子进程并抛出）。
   * @param server 服务器配置（stdio 形态：command/args/env/cwd）。
   * @param timeoutMs 请求超时（毫秒；缺省 10000）。
   * @returns 连接句柄（client + init 信息 + close）
   */
  public async connect(
    server: McpServerConfig,
    timeoutMs?: number | undefined,
  ): Promise<McpConnection> {
    if (!this.isAllowed(server.name)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        `MCP server "${String(server.name)}" 不在 ATTESTKERN_MCP_ALLOWLIST 白名单内（SEC-04 fail-closed）`,
      );
    }
    if (server.url !== undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        `手写 MCP 连接器只支持本地 stdio 服务器；"server.url=${String(server.url)}" 需要官方 SDK 连接器` +
          `（生产装配默认走 SDK，若见此报错说明被显式切回了手写实现）`,
      );
    }
    if (server.command === undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        `MCP 服务器 "${String(server.name)}" 既无 command 也无 url：请在配置里给出二选一` +
          `（本地进程给 command，远端服务器给 http/https url）`,
      );
    }
    const options: McpConnectorOptions = {
      command: server.command,
      // exactOptionalPropertyTypes：可选字段只在有值时写入，不显式塞 undefined。
      ...(server.args !== undefined ? { args: server.args } : {}),
      ...(server.env !== undefined ? { env: server.env } : {}),
      ...(server.cwd !== undefined ? { cwd: server.cwd } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    };
    McpProtocolNegotiator.select(this.host.env.current());
    const handle = this.stdio.launch(options);
    try {
      const opened = await this.handshake(
        handle,
        timeoutMs,
      );
      // 关闭顺序有讲究：**先**拒绝在途请求（`client.close()`），**再**关传输/子进程。
      // 反过来的话：`Transport` 契约没有关闭通知 ⇒ 在途请求只能等各自超时（默认 10s）
      // 才被拒，调用方在此期间表现为「卡住」（审计 §3.5 记录的形态）。
      return {
        client: opened.client,
        info: opened.info,
        close: () => {
          opened.client.close(`MCP 连接已关闭`);
          handle.close();
        },
        // 2026-10-21：进程退出/传输失败时通知网关（此前只能等下一次调用超时才暴露）。
        onExit: (listener) => {
          void handle.failure.catch(() => {
            listener();
          });
        },
      };
    } catch (error) {
      handle.close();
      throw error;
    }
  }

  /** 只接受最新版发现；失败拒绝连接，不重发旧版 initialize。 */
  private async handshake(
    handle: ReturnType<McpStdioTransport['launch']>,
    timeoutMs: number | undefined,
  ): Promise<{ client: McpConnection['client']; info: McpConnection['info'] }> {
    const client = new McpStatelessClient({
      transport: handle.transport,
      timeoutMs,
      inputHandler: new McpMrtrResumeBridge(undefined, this.host.resume, this.host.pending),
      clientCapabilities: { elicitation: {}, extensions: { [McpProtocol.EXTENSION_TASKS]: {} } },
      currentTrace: () => this.host.log.currentTrace(),
      resume: this.host.resume,
    });
    try {
      const info = await Promise.race([client.initialize(), handle.failure]);
      if (!McpProtocolNegotiator.supports(info.protocolVersion)) throw new AttestError(ErrorCode.NOT_SUPPORTED, 'MCP 服务端未提供 2026-07-28');
      return { client, info };
    } catch (error) { client.close(); throw error; }
  }

}
