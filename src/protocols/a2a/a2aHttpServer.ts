import http from 'node:http';
import type { A2aAgentCard } from '../../contracts/ports/a2aAgentCard.ts';
import type { A2aServerOptions } from '../../contracts/ports/a2aServerOptions.ts';
import type { A2aServerDefaults } from '../../contracts/ports/a2aServerDefaults.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { HostAuthGuard } from '../../contracts/ports/host/hostAuthGuard.ts';
import { A2aProtocol } from './a2aProtocol.ts';
import { A2aCardVerifier } from './a2aCardVerifier.ts';
import { A2aTaskService } from './a2aTaskService.ts';
import { A2aRpcError } from './a2aRpcError.ts';

/**
 * A2A 1.0 JSON-RPC HTTP 入口：发现卡片、鉴权、租户隔离与真实内核任务生命周期。
 *
 * 租户模型（2026-12-12 CR5/p26-4）：
 *  - 配 `tenantTokens` 时，租户必须由**匹配的令牌**推出（请求里的 `tenant` 只做一致性校验），
 *    令牌与会话/任务/挂起现场绑定 ⇒ 持 A 的令牌不能读写/取消 b 的任务；
 *  - 未配置时保留旧行为：`allowedTenants` 只是**命名空间**（单令牌下客户端自述租户），
 *    **不是鉴权隔离**——要隔离必须配 `tenantTokens`。
 */
export class A2aHttpServer {
  private readonly tasks: A2aTaskService;
  private readonly hostFacade: HostFacade;
  private readonly guard: HostAuthGuard;
  private readonly host: string;
  private readonly maxBodyBytes: number;
  /**
   * 租户 → 令牌表（配置后租户由令牌推出；`undefined` = 旧行为：租户是自述命名空间）。
   */
  private readonly tenantTokens: Readonly<Record<string, string>> | undefined;
  private server: http.Server | undefined;
  private listening: Promise<void> | undefined;
  private endpoint: string | undefined;
  private card: A2aAgentCard | undefined;
  private closing: Promise<void> | undefined;
  /** 组合根注入的运行默认值（阶段3.4-c3-d；协议层不再读 defaults 文件）。 */
  private readonly defaults: A2aServerDefaults;
  private static readonly requestShape = Shape.objectOf({
    jsonrpc: Shape.literal('2.0'), method: Shape.isString,
    id: (value: unknown): value is string | number => Shape.isString(value) || Shape.isNumber(value),
    params: Shape.optional(Shape.isObject),
  });

  /** @param options 真实 AgentPort、监听参数、租户令牌表以及可选信任卡片。 */
  public constructor(private readonly options: A2aServerOptions) {
    // 注入值运行时复核（fail-closed）：类型保证编译期形状，这里挡住越过类型注入的畸形数据。
    this.defaults = A2aHttpServer.defaultsOf(options.defaults);
    this.hostFacade = options.hostFacade;
    this.host = options.host ?? this.defaults.host;
    this.maxBodyBytes = options.maxBodyBytes ?? this.defaults.maxBodyBytes;
    const maxTasks = options.maxTasks ?? this.defaults.maxTasks;
    if (!Shape.isNonNegativeInt(maxTasks) || maxTasks === 0 || !Shape.isNonNegativeInt(this.maxBodyBytes) || this.maxBodyBytes === 0) throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A 容量必须为正整数');
    this.tenantTokens = A2aHttpServer.tenantTokensOf(options.token, options.tenantTokens);
    this.assertBindSafe(this.host, options.token, this.tenantTokens);
    // 配了租户令牌时不启用单令牌守卫：鉴权移到「每请求必须出示匹配的租户令牌」。
    this.guard = this.hostFacade.auth.create(this.tenantTokens === undefined ? (options.token ?? '') : '', [], this.hostFacade.auth.bindHostAllowList(this.host));
    this.tasks = new A2aTaskService(options.agent, maxTasks, this.hostFacade);
  }

  /** 实际 JSON-RPC 端点；未监听时拒绝返回虚构地址。 */
  public get url(): string {
    if (this.endpoint === undefined) throw new AttestError(ErrorCode.NOT_READY, 'A2A 尚未监听');
    return this.endpoint;
  }

  /** @returns 已监听的端点；自定义卡片验签/端点复核失败会关闭监听。 */
  public async listen(): Promise<string> {
    if (this.server !== undefined || this.closing !== undefined) throw new AttestError(ErrorCode.NOT_READY, 'A2A 服务不能重复启动');
    const configured = this.options.port ?? this.defaults.port;
    if (!Shape.isNonNegativeInt(configured) || configured > 65535) throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A 端口非法');
    const port = configured === 0 ? await this.hostFacade.ports.acquire(this.host) : configured;
    if (this.closing !== undefined) throw new AttestError(ErrorCode.NOT_READY, 'A2A 服务正在关闭');
    const server = http.createServer((request, response) => { void this.handle(request, response).catch(() => response.destroy()); });
    server.requestTimeout = this.defaults.requestTimeoutMs;
    this.server = server;
    try {
      this.listening = new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, this.host, () => { server.off('error', reject); resolve(); }); });
      await this.listening;
      if (this.closing !== undefined) throw new AttestError(ErrorCode.NOT_READY, 'A2A 服务正在关闭');
      const host = this.host.includes(':') ? `[${this.host}]` : this.host;
      this.endpoint = `http://${host}:${String(port)}/a2a`;
      this.card = this.options.card === undefined ? this.defaultCard() : await A2aCardVerifier.verify(this.options.card.value, this.options.card.trustedSpki);
      if (!this.card.supportedInterfaces.some((entry) => entry.url === this.endpoint && entry.protocolBinding === 'JSONRPC')) throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A 卡片未声明实际 JSONRPC 端点');
      if (this.card.capabilities['streaming'] === true || this.card.capabilities['pushNotifications'] === true || this.card.capabilities['extendedAgentCard'] === true) throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A 卡片不能声明本服务未提供的可选能力');
      return this.url;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  /** 关闭入口、取消本服务的在跑任务并释放所有 HTTP 连接。 */
  public close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    this.tasks.close();
    await this.listening?.catch(() => undefined);
    const server = this.server;
    if (server === undefined || !server.listening) return;
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    if (this.card === undefined || this.closing !== undefined) { this.json(response, 503, { error: 'not-ready' }); return; }
    // 卡片发现先于鉴权：A2A 1.0 客户端凭 /.well-known 卡片得知鉴权方式与端点，鉴权后置是引导前提。
    if (request.method === 'GET' && request.url === '/.well-known/agent-card.json') { this.json(response, 200, this.card); return; }
    if (!this.guard.verify({ url: request.url, headers: request.headers }, false)) { this.json(response, 401, { error: 'unauthorized' }); return; }
    if (request.method !== 'POST' || request.url !== '/a2a') { this.json(response, 404, { error: 'not-found' }); return; }
    // 2026-12-12 CR5/p26-3：`req` 的 close 在读完 body 时就已触发，必须盯 **res** 的 close；
    // 客户端超时/关页/断网后 run 不得继续跑满（与 AG-UI 同口径，成因注释见 aguiHttpServer）。
    const disconnect = new AbortController();
    response.on('close', () => { if (!response.writableEnded) disconnect.abort(); });
    response.on('error', () => disconnect.abort());
    let id: string | number | null = null;
    try {
      if (A2aProtocol.negotiateVersion(request.headers['a2a-version'] as string | undefined) === undefined) throw new A2aRpcError(-32009, '仅支持显式 A2A-Version: 1.0');
      const input: unknown = await this.read(request);
      if (!A2aHttpServer.requestShape(input)) throw new A2aRpcError(-32600, 'JSON-RPC 请求非法');
      id = input.id;
      const method = A2aProtocol.normalizeMethod(input.method);
      if (method === undefined) throw new A2aRpcError(-32601, '未知或旧版方法');
      const params = input.params ?? {};
      if (!Shape.objectOf({ tenant: Shape.optional(Shape.isString) })(params)) throw new A2aRpcError(-32602, 'tenant 非法');
      const tenant = this.tenantFor(request, params.tenant);
      if (tenant === undefined) throw new A2aRpcError(-32001, '租户不可访问');
      if (disconnect.signal.aborted) return;
      const result = await this.tasks.call(method, params, { tenant, signal: disconnect.signal });
      // 断连后结果无人接收：不再向已销毁的 response 写 200。
      if (response.destroyed || response.writableEnded) return;
      this.json(response, 200, { jsonrpc: '2.0', id, result });
    } catch (error) {
      if (response.destroyed || response.writableEnded) return;
      this.json(response, 200, { jsonrpc: '2.0', id, error: { code: error instanceof A2aRpcError ? error.rpcCode : -32603, message: error instanceof A2aRpcError ? error.message : 'Internal error' } });
    }
  }

  /**
   * 解析本次请求的租户。
   *
   * 配了 `tenantTokens`：租户**只能**由匹配的令牌推出；请求字段（若有）必须与推出值一致。
   * 未配置：旧行为（`allowedTenants` 命名空间准入，**不是**鉴权隔离）。
   * @param request 入站请求（读取 Authorization）。
   * @param requested 请求自述的租户。
   * @returns 获准租户；未获准为 undefined（调用方回 -32001）。
   */
  private tenantFor(request: http.IncomingMessage, requested: string | undefined): string | undefined {
    const tokens = this.tenantTokens;
    if (tokens === undefined) return A2aProtocol.routeTenant(requested, this.options.allowedTenants);
    const derived = A2aProtocol.tenantOfToken(A2aHttpServer.bearerOf(request), tokens);
    if (derived === undefined) return undefined;
    const declared = requested === undefined || requested.trim() === '' ? derived : requested.trim();
    if (declared !== derived) return undefined;
    const allowed = this.options.allowedTenants;
    return allowed !== undefined && !allowed.includes(derived) ? undefined : derived;
  }

  private async read(request: http.IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = []; let bytes = 0;
    for await (const value of request) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as string);
      bytes += chunk.length;
      if (bytes > this.maxBodyBytes) throw new A2aRpcError(-32600, '请求超过容量');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
    catch { throw new A2aRpcError(-32700, 'JSON 非法'); }
  }

  private json(response: http.ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(body));
  }

  private defaultCard(): A2aAgentCard {
    return { name: 'AttestKernel', description: '可审计的内核任务执行服务', version: '1.0',
      supportedInterfaces: this.options.allowedTenants === undefined ? [{ url: this.url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }] : this.options.allowedTenants.map((tenant) => ({ url: this.url, protocolBinding: 'JSONRPC', protocolVersion: '1.0', tenant })),
      capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
      defaultInputModes: ['text/plain', 'application/json'], defaultOutputModes: ['text/plain'],
      skills: [{ id: 'kernel-task', name: 'Kernel task', description: '经内核门禁执行任务；挂起后以 data.resumeCommands 提交裁决', tags: ['agent', 'tools'] }],
    };
  }

  /**
   * 规整并校验租户令牌表。
   * @param token 单令牌（与 `tenantTokens` 互斥）。
   * @param tenantTokens 租户 → 令牌表（缺省 = 旧行为）。
   * @returns 校验后的表；未配置为 undefined。
   */
  private static tenantTokensOf(
    token: string | undefined,
    tenantTokens: Readonly<Record<string, string>> | undefined,
  ): Readonly<Record<string, string>> | undefined {
    if (tenantTokens === undefined) return undefined;
    const shape = Shape.recordOf(Shape.matching(/\S/u));
    if (!shape(tenantTokens) || Object.keys(tenantTokens).some((tenant) => tenant.trim() === '')) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A tenantTokens 必须是非空 { 租户: 令牌 } 表');
    }
    if (Object.keys(tenantTokens).length === 0) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A tenantTokens 不能为空表（未配置请省略该选项）');
    }
    if (token !== undefined && token.trim() !== '') {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A token 与 tenantTokens 互斥：tenantTokens 已按租户鉴权');
    }
    return tenantTokens;
  }

  /**
   * 绑定安全裁决：非回环绑定必须配令牌。
   * @param host 绑定地址。
   * @param token 单令牌。
   * @param tenantTokens 租户令牌表。
   * @returns 无返回值（不安全时抛错）。
   */
  private assertBindSafe(
    host: string,
    token: string | undefined,
    tenantTokens: Readonly<Record<string, string>> | undefined,
  ): void {
    // 配了租户令牌时每个 POST 都必须出示匹配令牌 ⇒ 与 endpoint token 等效，满足「非回环必须鉴权」。
    if (tenantTokens !== undefined) return;
    this.hostFacade.auth.assertBindSafe(host, token);
  }

  /**
   * 取请求的 Bearer 令牌（缺省 / 非 Bearer 形态为 undefined）。
   * @param request 入站请求。
   * @returns 令牌原文。
   */
  private static bearerOf(request: http.IncomingMessage): string | undefined {
    const header = request.headers['authorization'];
    if (typeof header !== 'string') return undefined;
    const prefix = 'Bearer ';
    return header.startsWith(prefix) ? header.slice(prefix.length).trim() : undefined;
  }

  private static defaultsOf(value: A2aServerDefaults): A2aServerDefaults {
    const shape = Shape.objectOf({ host: Shape.isString, port: Shape.isNonNegativeInt, maxBodyBytes: Shape.isNonNegativeInt, maxTasks: Shape.isNonNegativeInt, requestTimeoutMs: Shape.isNonNegativeInt });
    if (!shape(value)) throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A 默认值非法');
    return value;
  }
}
