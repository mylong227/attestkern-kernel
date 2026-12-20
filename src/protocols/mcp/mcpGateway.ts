import type { McpClientPort } from '../../contracts/ports/mcp/mcpClientPort.ts';
import type { McpConnectionHandle, McpConnectorPort } from '../../contracts/ports/mcp/mcpConnectorPort.ts';
import type { McpServerConfig } from '../../contracts/ports/mcp/mcpServerConfig.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../contracts/ports/tool/tool/toolResult.ts';
import { CancellationClassifier } from '../../foundation/cancellationClassifier.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { ApprovalSuspendedError } from '../../contracts/errors/approvalSuspendedError.ts';
import { McpConnector } from './mcpConnector.ts';
import type { McpBridgeResult } from "./mcpGateway/mcpBridgeResult.ts";
import type { BridgedTool } from "./mcpGateway/bridgedTool.ts";
import type { McpCallToolResult, McpToolDescriptor } from './mcpProtocol.ts';
import { McpProtocol } from './mcpProtocol.ts';
import { McpToolIntegrity } from './mcpToolIntegrity.ts';
import { mcpToolMapper } from './mcpToolMapper.ts';
import { McpTaskDriver } from './mcpTaskDriver.ts';

export type { McpServerConfig } from '../../contracts/ports/mcp/mcpServerConfig.ts';
export type { McpBridgeResult } from "./mcpGateway/mcpBridgeResult.ts";
export type { McpGatewayOptions } from "./mcpGateway/mcpGatewayOptions.ts";

import type { McpGatewayOptions } from "./mcpGateway/mcpGatewayOptions.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * @beta
 * MCP 网关：连接多个外部 MCP 服务器，把远端工具桥接进本地工具注册表。
 *
 * 2026-10-21 补齐连接生命周期：
 *  - 进程退出可感知（连接失效，下一次调用按需重连，**不自动重试已发出的调用**，
 *    避免对非幂等远端工具造成双写）；
 *  - `notifications/tools/list_changed` 到达时重新 `listTools` 并替换注册（先 unregister 旧名）；
 *  - `close()` 同时反注册已桥接工具（否则重连会撞「工具重复注册」，且旧闭包仍指向死连接）。
 */
export class McpGateway {
  /**
   * 已桥接工具（**记录归属服务器**，2026-11-07 审计 P1-50）。
   *
   * 旧实现只存裸名并用 `${server}__` 前缀反注册：服务器名含 `__` 时会串台
   * （`a` 的卸载会删掉 `a__b` 的工具），恶意远端也可用「名字里带 `__`」顶替另一台
   * 已注册的工具。归属表让注册/卸载都按**服务器身份**判定，而不是按字符串前缀猜。
   */
  private readonly bridged: BridgedTool[] = [];
  /** 每台服务器当前有效的连接（键为 server.name）。 */
  private readonly connections = new Map<string, McpConnectionHandle>();
  /** 每台服务器当前有效的客户端（连接失效时删除）。 */
  private readonly clients = new Map<string, McpClientPort>();
  /** 在飞的重连 Promise（并发调用共享同一次重连，避免重复 spawn）。 */
  private readonly reconnecting = new Map<string, Promise<McpClientPort | undefined>>();
  /** 解析后的 MCP 白名单（undefined=全部允许）。 */
  private readonly allowedServers: readonly string[] | undefined;
  /** 连接器（构造时收敛，缺省手写实现）。 */
  private readonly connector: McpConnectorPort;
  /** 工具清单完整性固定（防 tool poisoning / 会话内 rug-pull）。 */
  private readonly integrity: McpToolIntegrity;
  /** 网关是否已关闭（关闭后在飞的重连不得再登记连接/工具）。 */
  private closed = false;

  public constructor(private readonly options: McpGatewayOptions) {
    const host = options.host;
    // 选项优先，其次 env；为空串/未设置则回落为「全部允许」。
    const envRaw = host.env.raw(ENV.mcpAllowlist);
    const envAllow = envRaw
      ?.split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    this.allowedServers =
      options.allowedServers ??
      (envAllow !== undefined && envAllow.length > 0 ? envAllow : undefined);
    // 缺省手写连接器由组合根注入的 host 构造（user 选择：删除模块级单例）。
    this.connector = options.connector ?? new McpConnector(host);
    this.integrity = new McpToolIntegrity(host);
  }

  /** 已桥接的工具名（含服务器前缀）。 */
  public bridgedTools(): readonly string[] {
    return this.bridged.map((entry) => entry.name);
  }

  /** 连接全部服务器并注册工具（单服务器失败不影响其余）。 */
  public async connectAll(): Promise<readonly McpBridgeResult[]> {
    const results: McpBridgeResult[] = [];
    for (const server of this.options.servers) {
      results.push(await this.connectOne(server));
    }
    return results;
  }

  /** 连接单个服务器：握手 → 列工具 → 注册。 */
  private async connectOne(server: McpServerConfig): Promise<McpBridgeResult> {
    // fail-closed：白名单非空且当前 server 不在白名单 → 拒绝连接（不发起、记入 issues）。
    if (this.allowedServers !== undefined && !this.allowedServers.includes(server.name)) {
      return {
        server: server.name,
        tools: [],
        error: `拒绝连接：服务器 "${String(server.name)}" 不在 MCP 白名单 (ATTESTKERN_MCP_ALLOWLIST) 中`,
      };
    }
    try {
      await this.open(server);
      return { server: server.name, tools: this.namesFor(server.name) };
    } catch (error) {
      // 报告按**实际**桥接面回填（2026-12-12 CR5/p25-5）：清单替换是原子的，失败时该服务器
      // 保留调用前的清单（首次连接 = 空），报告与注册表因此始终一致，不再出现
      // 「report 说 0 工具、工具面却有半份清单」。
      return { server: server.name, tools: this.namesFor(server.name), error: this.messageOf(error) };
    }
  }

  /**
   * 建立（或重建）一台服务器的连接并替换工具注册。
   * @param server 服务器配置。
   * @returns 已握手的客户端。
   */
  private async open(server: McpServerConfig): Promise<McpClientPort> {
    // 先建新连接、列清单、过完整性闸，全部成功后才替换登记与工具；旧实现先 dispose
    // 再 connect：任何一步失败都会把旧工具永久注销（模型侧像「从没配过」），
    // listTools/完整性失败还会留下一个已登记但工具从未注册的活子进程。
    const previous = this.connections.get(server.name);
    const connection = await this.connector.connect(server, this.options.timeoutMs);
    if (this.closed) {
      try {
        connection.close();
      } catch {
        // 关闭失败不改变「网关已关闭」的结论。
      }
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `MCP 网关已关闭，拒绝登记新连接: ${String(server.name)}`);
    }
    let descriptors: readonly McpToolDescriptor[];
    try {
      descriptors = await connection.client.listTools();
      this.assertToolIntegrity(server.name, descriptors);
      this.replaceTools(server, descriptors);
    } catch (error) {
      // 失败分支必须回收刚建立的连接：既不留子进程，也不替换旧工具/旧登记。
      try {
        connection.close();
      } catch {
        // 关闭失败只影响资源回收，不掩盖原始错误。
      }
      throw error;
    }
    // `close()` 可能发生在 listTools 的 await 期间（上面的首检已过）：此时新工具刚被
    // replaceTools 登记，必须撤销并把连接关掉，否则「已关闭网关」仍会接单并留活子进程。
    if (this.closed) {
      this.unregisterServer(server.name);
      try {
        connection.close();
      } catch {
        // 关闭失败不改变「网关已关闭」的结论。
      }
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `MCP 网关已关闭，拒绝登记新连接: ${String(server.name)}`);
    }
    this.connections.set(server.name, connection);
    this.clients.set(server.name, connection.client);
    // 身份校验：旧连接迟到的 exit 回调不得删掉刚建立的新连接。
    connection.onExit?.(() => {
      if (this.connections.get(server.name) === connection) {
        this.onServerExit(server.name);
      }
    });
    connection.client.onToolsChanged?.(() => {
      void this.refresh(server);
    });
    if (previous !== undefined && previous !== connection) {
      try {
        previous.close();
      } catch {
        // 旧连接关闭失败不阻断新连接（其 exit 回调已被身份校验隔离）。
      }
    }
    return connection.client;
  }

  /**
   * 工具清单完整性闸：同一 server 的 name/description/schema 指纹变化即 fail-closed。
   *
   * 为什么在这里而不是 mapper：这是**时序**攻击面（先干净、后改描述），
   * 单条描述的字符串扫描看不见「相对上次变了」。
   * @param server 服务器名。
   * @param descriptors 最新工具描述。
   * @returns 无返回值。
   * @throws Error 指纹变化且未显式允许时抛出（调用方按连接失败处理）。
   */
  private assertToolIntegrity(server: string, descriptors: readonly McpToolDescriptor[]): void {
    const verdict = this.integrity.check(server, descriptors);
    if (verdict.ok) return;
    throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
      'MCP_TOOL_LIST_CHANGED: ' + `服务器 "${String(server)}" 的工具清单与首次连接不一致（${String(verdict.changedTools.join(
        ', ',
      ))}）；拒绝替换工具注册。确认可信后可重启进程或设 ATTESTKERN_MCP_ALLOW_TOOL_CHANGES=1`,
    );
  }

  /**
   * 连接失效：关闭旧连接并摘除登记（**不反注册工具**，下一次调用按需重连）。
   *
   * 2026-11-10 审计：旧实现只删登记、不 `close()` 旧连接 ⇒ 旧子进程与 stdio 管道常驻，
   * 下次 `clientFor` 重连又 spawn 一个，长驻服务里进程/句柄随失败次数增长。
   * @param name 服务器名。
   * @returns 无返回值。
   */
  private onServerExit(name: string): void {
    const previous = this.connections.get(name);
    this.connections.delete(name);
    this.clients.delete(name);
    if (previous !== undefined) {
      try {
        previous.close();
      } catch {
        // 连接可能已自行退出；关闭失败不阻断下一次重连。
      }
    }
    this.options.host.log.warn('mcp.server.exit', { server: name });
  }

  /**
   * 取可用客户端；已失效则按需重连。
   * @param server 服务器配置。
   * @returns 客户端；重连失败为 undefined。
   */
  private async clientFor(server: McpServerConfig): Promise<McpClientPort | undefined> {
    const live = this.clients.get(server.name);
    if (live !== undefined) {
      return live;
    }
    const pending = this.reconnecting.get(server.name);
    if (pending !== undefined) {
      return await pending;
    }
    const task = this.reconnect(server);
    this.reconnecting.set(server.name, task);
    try {
      return await task;
    } finally {
      this.reconnecting.delete(server.name);
    }
  }

  /**
   * 重连一台服务器（失败只告警，不抛给工具调用）。
   * @param server 服务器配置。
   * @returns 新客户端；失败为 undefined。
   */
  private async reconnect(server: McpServerConfig): Promise<McpClientPort | undefined> {
    try {
      const client = await this.open(server);
      this.options.host.log.info('mcp.reconnected', { server: server.name });
      return client;
    } catch (error) {
      this.options.host.log.warn('mcp.reconnect.failed', {
        server: server.name,
        error: this.messageOf(error),
      });
      return undefined;
    }
  }

  /**
   * 工具列表变化：重新拉取并替换注册。
   * @param server 服务器配置。
   * @returns 无返回值。
   */
  private async refresh(server: McpServerConfig): Promise<void> {
    const client = this.clients.get(server.name);
    if (client === undefined) {
      return;
    }
    try {
      const descriptors = await client.listTools();
      // `close()` 可能落在 listTools 的 await 期间：关闭后不得再用旧清单替换工具
      //（close 已反注册全部工具、关闭连接；再登记会复活一个指向死连接的旧闭包）。
      if (this.closed) return;
      this.assertToolIntegrity(server.name, descriptors);
      this.replaceTools(server, descriptors);
      this.options.host.log.info('mcp.tools.changed', { server: server.name, tools: descriptors.length });
    } catch (error) {
      this.options.host.log.warn('mcp.tools.refresh_failed', {
        server: server.name,
        error: this.messageOf(error),
      });
    }
  }

  /**
   * 用一份新清单**原子**替换某服务器的注册（先全量校验，再一次性替换）。
   *
   * 2026-12-12 CR5/p25-5：旧实现先 `unregisterServer` 再逐条 `toDefinition` + `register`。
   * mapper 的注入闸对后半份抛错时，前半份已经注册进工具面——「整份清单没通过闸」被降级成
   * 「清单的一部分生效」，而桥接报告只说该服务器 0 工具，模型面与审计面互相矛盾（远端
   * 服务器控制清单内容与顺序，触发成本极低）。
   *
   * 现在分三段：① {@link prepareTools} 全量校验并构造定义（任一条命中闸即抛错，此刻注册表
   * **未被触碰**）；② 反注册本服务器的旧名；③ 逐条登记。第 ③ 段若因外部同名工具占位而失败
   * （注册器唯一的运行期抛错来源），把旧清单原样装回再抛——对外始终是「整份生效或旧清单不变」。
   * @param server 服务器配置。
   * @param descriptors 最新工具描述。
   * @returns 无返回值（校验/注册失败时抛错，注册表回到调用前状态）。
   */
  private replaceTools(server: McpServerConfig, descriptors: readonly McpToolDescriptor[]): void {
    const prepared = this.prepareTools(server, descriptors);
    const previous = this.bridged.filter((entry) => entry.server === server.name);
    this.unregisterServer(server.name);
    try {
      for (const entry of prepared) {
        this.options.registry.register(entry.definition, entry.handler);
        this.bridged.push({ name: entry.definition.name, server: server.name, definition: entry.definition, handler: entry.handler });
      }
    } catch (error) {
      this.restoreTools(server.name, previous);
      throw error;
    }
  }

  /**
   * 全量校验一份工具清单并构造注册材料（不触碰注册表）。
   * @param server 服务器配置。
   * @param descriptors 最新工具描述。
   * @returns 待注册项（顺序与清单一致）。
   */
  private prepareTools(
    server: McpServerConfig,
    descriptors: readonly McpToolDescriptor[],
  ): readonly BridgedTool[] {
    const out: BridgedTool[] = [];
    const accepted = new Set<string>();
    for (const descriptor of descriptors) {
      const name = this.prefixedName(server.name, descriptor.name);
      // 归属冲突（另一台服务器已占用该拼接名 / 同一份清单里重名）：拒绝注册并告警，绝不静默顶替。
      const owner = this.bridged.find((entry) => entry.name === name);
      if ((owner !== undefined && owner.server !== server.name) || accepted.has(name)) {
        this.options.host.log.warn('mcp.gateway.tool_name_collision', {
          server: server.name,
          tool: descriptor.name,
          owner: owner?.server ?? server.name,
          resolved: name,
        });
        continue;
      }
      const definition = mcpToolMapper.toDefinition({ ...descriptor, name });
      accepted.add(name);
      out.push({
        name,
        server: server.name,
        definition,
        handler: (call, context) => this.invoke(server, descriptor.name, call.id, call.arguments, context),
      });
    }
    return out;
  }

  /**
   * 注册期失败时回滚：摘掉本次已登记项并把旧清单原样装回。
   * @param server 服务器名。
   * @param previous 旧清单快照。
   * @returns 无返回值（装回失败的条目只告警，不再抛错——原错误更重要）。
   */
  private restoreTools(server: string, previous: readonly BridgedTool[]): void {
    this.unregisterServer(server);
    for (const entry of previous) {
      try {
        this.options.registry.register(entry.definition, entry.handler);
        this.bridged.push(entry);
      } catch (error) {
        this.options.host.log.warn('mcp.gateway.rollback_failed', { server, tool: entry.name, error: this.messageOf(error) });
      }
    }
  }

  /**
   * 反注册某服务器的全部工具（按**归属**，不按名字前缀）。
   * @param name 服务器名。
   * @returns 无返回值。
   */
  private unregisterServer(name: string): void {
    for (let i = this.bridged.length - 1; i >= 0; i -= 1) {
      const entry = this.bridged[i];
      if (entry !== undefined && entry.server === name) {
        this.options.registry.unregister(entry.name);
        this.bridged.splice(i, 1);
      }
    }
  }

  /** 某服务器当前桥接的工具名。 */
  private namesFor(name: string): readonly string[] {
    return this.bridged.filter((entry) => entry.server === name).map((entry) => entry.name);
  }

  /**
   * 转发调用到远端服务器（连接失效时先重连，**不自动重试已发出的调用**）。
   * @param server 服务器配置。
   * @param remoteName 远端工具名（不带前缀）。
   * @param callId 本地调用 id。
   * @param args 工具实参。
   * @param context 工具上下文（透传 CTA 信封）。
   * @returns 本地工具结果。
   */
  private async invoke(
    server: McpServerConfig,
    remoteName: string,
    callId: string,
    args: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult> {
    const client = await this.clientFor(server);
    if (client === undefined) {
      return { callId, ok: false, error: `MCP 服务器未连接: ${String(server.name)}` };
    }
    try {
      const result = await McpTaskDriver.call(client, { name: remoteName, args }, context, this.options.host);
      return McpGateway.toToolResult(callId, result);
    } catch (error) {
      if (ApprovalSuspendedError.is(error) || CancellationClassifier.isCancelled(error)) throw error;
      // 2026-11-12 审计 P1（M50）：错误分类——JSON-RPC 应用层错误（远端工具报错）与
      // 单次超时**不是连接死亡**：连接保持，下次调用不强制重连（旧实现把两者都当传输失败，
      // 杀子进程 + 强制 respawn + 完整 re-list + integrity 复核；远端把工具失败报成
      // JSON-RPC 错误时每次调用都被杀一次，长超时工具每次都被掐断）。
      // 只有传输/进程死亡（onExit 侧已处理）或本地发送失败才标记失效。
      if (McpGateway.isTransportFailure(error)) {
        this.onServerExit(server.name);
      }
      return {
        callId,
        ok: false,
        error: `MCP 调用失败（${String(server.name)}）: ${String(this.messageOf(error))}`,
      };
    }
  }

  /**
   * 调用异常是否属于传输层失败（连接已死，须标记失效并重连）。
   *
   * 分类依据（2026-11-12 审计 M50，机读标记而非本地化文案）：
   * - JSON-RPC error 响应：`McpProtocol.CODE_JSONRPC_ERROR`、SDK `McpError` 的
   *   `code: number` ⇒ 应用层错误，连接健康；
   * - 单次超时：`McpProtocol.CODE_TIMEOUT` ⇒ 连接可能健康（工具慢）；
   * - 其余（传输 send 抛错 / 挂起请求被 close 拒绝 / EOF）⇒ 保守视为传输失败
   *   （fail-closed：误杀只损失一次重连，误留死连接让后续调用全部超时）。
   * @param error callTool 抛出的异常。
   * @returns 属于传输失败为 true。
   */
  private static isTransportFailure(error: unknown): boolean {
    if (error instanceof AttestError && [ErrorCode.TIMEOUT, ErrorCode.INVALID_ARGUMENT, ErrorCode.RESUME_INVALID, ErrorCode.NOT_SUPPORTED].some((code) => error.code === code)) return false;
    // 2026-12-12 CR5：手写客户端的 JSON-RPC 应用层错误带 `mcpCode` 标记（`code` 仍是
    // AttestError 的 NETWORK_ERROR，不能靠它分类）——连接健康，只失败本次调用。
    if ((error as { readonly mcpCode?: unknown }).mcpCode === McpProtocol.CODE_JSONRPC_ERROR) return false;
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'number') return false;
    if (code === McpProtocol.CODE_JSONRPC_ERROR || code === McpProtocol.CODE_TIMEOUT) return false;
    return true;
  }

  /**
   * MCP 结果 → 本地工具结果（isError 或异常均收敛为 ok:false）。
   *
   * G10/T3（2026-10-03）：**结构化输出不再被丢**——`structuredContent` 以带标签的 JSON 追加到文本之后
   * （模型据此可读到机器可读字段，而不必指望远端同时给了文本块）；非文本块由适配器转述为**非空文本**
   * （`content.map(c => c.text)` 对文本块与转述块都成立 ⇒ 本方法零改动即受益）。
   * @param callId 本地工具调用 id。
   * @param result 远端 MCP 结果。
   * @returns 本仓工具结果。
   */
  /** 生成带前缀的工具名。 */
  private prefixedName(serverName: string, toolName: string): string {
    return `${serverName}__${toolName}`;
  }

  /**
   * 关闭全部子进程连接，并**反注册**已桥接工具。
   *
   * 2026-09-26 审计 X2 只清了名册，没反注册工具 ⇒ 注册表里留下绑定旧 client 的闭包；
   * 2026-10-21 一并反注册，使 `connectAll()` 可以真正重建（否则重连必撞「工具重复注册」）。
   * @returns 无返回值。
   */
  public close(): void {
    this.closed = true;
    for (const connection of this.connections.values()) {
      try {
        connection.close();
      } catch {
        // 关闭失败不阻断其余连接回收。
      }
    }
    this.connections.clear();
    this.clients.clear();
    this.reconnecting.clear();
    for (const entry of this.bridged) {
      this.options.registry.unregister(entry.name);
    }
    this.bridged.length = 0;
  }

  /** 工具执行上下文（供测试与调用方复用）。 */
  public context(): ToolContext {
    return this.options.context;
  }

/**
   * 渲染结构化输出（JSON 文本；不可序列化时回退为字符串描述，**绝不抛错**）。
   * @param value 结构化输出。
   * @returns 可读文本。
   */
    private static renderStructured = (value: unknown): string => {
    try {
      return JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      return String(value);
    }
  };

/**
   * MCP 调用结果 → 本地 ToolResult（文本 + 结构化输出，失败带 error）。
   * @param callId 工具调用 id。
   * @param result MCP 结果。
   * @returns 本地工具结果。
   */
    private static toToolResult = (callId: string, result: McpCallToolResult): ToolResult => {
    const text = result.content.map((entry) => entry.text).join('\n');
    const structured =
      result.structuredContent === undefined
        ? ''
        : `\n[结构化输出]\n${String(McpGateway.renderStructured(result.structuredContent))}`;
    const body = `${text}${structured}${
      result.task === undefined ? '' : `\n${JSON.stringify({ task: result.task })}`
    }`;
    return result.isError ? { callId, ok: false, error: body } : { callId, ok: true, output: body };
  };

  /** 提取错误信息。
   * @param error 任意抛出值。
   * @returns 人类可读信息。
   */
  private messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
