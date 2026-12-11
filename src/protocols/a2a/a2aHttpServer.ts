import http from 'node:http';
import type { A2aAgentCard } from '../../contracts/ports/a2aAgentCard.ts';
import type { A2aServerOptions } from '../../contracts/ports/a2aServerOptions.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { builtinDefaults, SafePort, ServerAuthGuard, Shape } from '../../kernel/protocolsSupport.ts';
import { A2aProtocol } from './a2aProtocol.ts';
import { A2aCardVerifier } from './a2aCardVerifier.ts';
import { A2aTaskService } from './a2aTaskService.ts';
import { A2aRpcError } from './a2aRpcError.ts';

/** A2A 1.0 JSON-RPC HTTP 入口：发现卡片、鉴权、租户隔离与真实内核任务生命周期。 */
export class A2aHttpServer {
  private readonly tasks: A2aTaskService;
  private readonly guard: ServerAuthGuard;
  private readonly host: string;
  private readonly maxBodyBytes: number;
  private server: http.Server | undefined;
  private listening: Promise<void> | undefined;
  private endpoint: string | undefined;
  private card: A2aAgentCard | undefined;
  private closing: Promise<void> | undefined;
  private static readonly defaults = A2aHttpServer.defaultsOf(builtinDefaults.json('a2a'));
  private static readonly requestShape = Shape.objectOf({
    jsonrpc: Shape.literal('2.0'), method: Shape.isString,
    id: (value: unknown): value is string | number => Shape.isString(value) || Shape.isNumber(value),
    params: Shape.optional(Shape.isObject),
  });

  /** @param options 真实 AgentPort、监听参数以及可选信任卡片。 */
  public constructor(private readonly options: A2aServerOptions) {
    this.host = options.host ?? A2aHttpServer.defaults.host;
    this.maxBodyBytes = options.maxBodyBytes ?? A2aHttpServer.defaults.maxBodyBytes;
    const maxTasks = options.maxTasks ?? A2aHttpServer.defaults.maxTasks;
    if (!Shape.isNonNegativeInt(maxTasks) || maxTasks === 0 || !Shape.isNonNegativeInt(this.maxBodyBytes) || this.maxBodyBytes === 0) throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A 容量必须为正整数');
    ServerAuthGuard.assertBindSafe(this.host, options.token);
    this.guard = new ServerAuthGuard(options.token ?? '', [], ServerAuthGuard.bindHostAllowList(this.host));
    this.tasks = new A2aTaskService(options.agent, maxTasks);
  }

  /** 实际 JSON-RPC 端点；未监听时拒绝返回虚构地址。 */
  public get url(): string {
    if (this.endpoint === undefined) throw new AttestError(ErrorCode.NOT_READY, 'A2A 尚未监听');
    return this.endpoint;
  }

  /** @returns 已监听的端点；自定义卡片验签/端点复核失败会关闭监听。 */
  public async listen(): Promise<string> {
    if (this.server !== undefined || this.closing !== undefined) throw new AttestError(ErrorCode.NOT_READY, 'A2A 服务不能重复启动');
    const configured = this.options.port ?? A2aHttpServer.defaults.port;
    if (!Shape.isNonNegativeInt(configured) || configured > 65535) throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A 端口非法');
    const port = configured === 0 ? await SafePort.acquire(this.host) : configured;
    if (this.closing !== undefined) throw new AttestError(ErrorCode.NOT_READY, 'A2A 服务正在关闭');
    const server = http.createServer((request, response) => { void this.handle(request, response).catch(() => response.destroy()); });
    server.requestTimeout = A2aHttpServer.defaults.requestTimeoutMs;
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
    if (!this.guard.verify(request, false)) { this.json(response, 401, { error: 'unauthorized' }); return; }
    if (request.method !== 'POST' || request.url !== '/a2a') { this.json(response, 404, { error: 'not-found' }); return; }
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
      const tenant = A2aProtocol.routeTenant(params.tenant, this.options.allowedTenants);
      if (tenant === undefined) throw new A2aRpcError(-32001, '租户不可访问');
      const result = await this.tasks.call(method, params, tenant);
      this.json(response, 200, { jsonrpc: '2.0', id, result });
    } catch (error) {
      this.json(response, 200, { jsonrpc: '2.0', id, error: { code: error instanceof A2aRpcError ? error.rpcCode : -32603, message: error instanceof A2aRpcError ? error.message : 'Internal error' } });
    }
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

  private static defaultsOf(value: unknown): { host: string; port: number; maxBodyBytes: number; maxTasks: number; requestTimeoutMs: number } {
    const shape = Shape.objectOf({ host: Shape.isString, port: Shape.isNonNegativeInt, maxBodyBytes: Shape.isNonNegativeInt, maxTasks: Shape.isNonNegativeInt, requestTimeoutMs: Shape.isNonNegativeInt });
    if (!shape(value)) throw new AttestError(ErrorCode.CONFIG_ERROR, 'A2A 默认值非法');
    return value;
  }
}
