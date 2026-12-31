import { McpHttpBodyReader } from './mcpHttpBodyReader.ts';
/**
 * MCP 2026-07-28 **Streamable HTTP** 服务端路由（零依赖，基于 `node:http`）。
 *
 * 本类把 {@link McpServer} 的 JSON-RPC 能力暴露到 HTTP：
 *  - `POST`：读 body（1 MiB 上限 + 读超时）→ 解析单条/批量 JSON-RPC → 校验
 *    `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name` 与请求体一致 → 分发；
 *    普通请求回 `application/json`，`subscriptions/listen` 回 `text/event-stream` 长流；
 *  - `GET`：健康/能力自述（便于探活与人工核对端点）；
 *  - `OPTIONS`：CORS 预检；
 *  - 其它方法：`405` + `Allow`。
 *
 * 长生命周期响应流复用 {@link McpSseResponseTransport}：它按原始 JSON-RPC id 把
 * ack/通知/完成响应写入**发起 listen 的那条 POST**，本类只负责 socket 写入与断开注销。
 *
 * 配置归一化、头一致性校验与 CORS 等纯函数在 `mcpHttpSupport.ts`；本文件只保留
 * 「HTTP 路由 + socket 生命周期 + 响应写出」，以守住单文件/单类体量阈值。
 *
 * 错误口径（HTTP 状态 + JSON-RPC error）：
 *  - `400`：JSON 解析失败（`-32700`）、请求信封非法/头不一致（`-32020`）、版本不支持（`-32022`）；
 *  - `406`：`Accept` 不允许所需响应类型；
 *  - `413`：请求体超过上限（默认 1 MiB）；
 *  - `415`：`Content-Type` 不是 `application/json`；
 *  - `408`：读取请求体超时；
 *  - `200`：服务端已分发的 JSON-RPC 错误（如 `-32602` / `-32601` / 工具 `isError`）。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { McpServerInfo } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import type { RequestId } from '../../contracts/ports/server/requestId.ts';
import type { RpcMessage, RpcRequest } from '../../contracts/server/jsonRpc.ts';
import { jsonRpc } from '../../contracts/server/jsonRpc.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { HostAuthGuard } from '../../contracts/ports/host/hostAuthGuard.ts';
import type { McpHttpServerOptions } from "./mcpHttpServer/mcpHttpServerOptions.ts";
import { McpHttp } from './mcpHttpSupport/mcpHttp.ts';
import type { McpHttpListenAddress } from './mcpHttpSupport/mcpHttpListenAddress.ts';
import type { McpHttpServerConfig } from './mcpHttpSupport/mcpHttpServerConfig.ts';
import type { NormalizedHttpConfig } from './mcpHttpSupport/normalizedHttpConfig.ts';
import { McpProtocol } from './mcpProtocol.ts';
import { McpServer } from './mcpServer.ts';
import { McpSseResponseTransport } from './mcpSseResponseTransport.ts';
import { McpProgressStream } from './mcpProgressStream.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
export type { McpHttpServerOptions } from "./mcpHttpServer/mcpHttpServerOptions.ts";

// 配置/监听地址契约在支撑层定义，这里再导出以维持「从 McpHttpServer 模块取类型」的 API 面。
export type { McpHttpListenAddress } from './mcpHttpSupport/mcpHttpListenAddress.ts';
export type { McpHttpServerConfig } from './mcpHttpSupport/mcpHttpServerConfig.ts';

/**
 * @beta
 * MCP Streamable HTTP 服务端：组合 `node:http` + {@link McpSseResponseTransport} + {@link McpServer}。
 *
 * 一个实例对应一个端点（默认 `/mcp`）；`listen()` 可重复调用（已监听时直接回报地址），
 * `close()` 幂等且会先优雅结束全部 `subscriptions/listen` 流再关 socket。
 */
export class McpHttpServer {
  private readonly bodyReader: McpHttpBodyReader;
  private readonly authorize: McpHttpServerConfig['authorize'];
  /** SSE 慢客户端积压上限（字节）：超过即关闭该订阅流（2026-11-10 内存审计）。 */
  private static readonly MAX_SSE_BACKLOG_BYTES = 8 * 1024 * 1024;

  /** 归一化监听配置。 */
  private readonly config: NormalizedHttpConfig;
  /** 对外上报的服务端信息（GET 健康与 McpServer 共用）。 */
  private readonly info: McpServerInfo;
  /** 底层 MCP 服务端（宿主可经此发布订阅通知）。 */
  public readonly mcp: McpServer;
  /** 按 POST 请求分流的 SSE 传输。 */
  private readonly transport: McpSseResponseTransport;
  /** node:http 服务器实例。 */
  private readonly http: Server;
  /** 活跃的 SSE 响应（键为 `subscriptions/listen` 的请求 id）。 */
  private readonly sse = new Map<RequestId, ServerResponse>();
  /** `close()` 的幂等缓存。 */
  private closePromise: Promise<void> | undefined;
  /** 宿主能力门面（阶段3步骤3.4-c3-f）：经构造注入，协议层不 import kernel 实现。 */
  private readonly host: HostFacade;
  /** 暴露守卫（Bearer 令牌鉴权；配置了令牌时实际请求全端点生效，OPTIONS 预检免鉴权）。 */
  private readonly guard: HostAuthGuard;

  /**
   * @param options MCP 服务端选项（tools/context/gate/resources/prompts/extensions/cache/inputRequired）。
   * @param config 监听配置（host/port/path 与可选上限/令牌；令牌缺省回落 `ATTESTKERN_SERVE_TOKEN`）。
   * @param host 宿主能力门面（阶段3步骤3.4-c3-f，必填）：日志/环境/限制/端口/鉴权经此注入。
   */
  public constructor(options: McpHttpServerOptions, config: McpHttpServerConfig, host: HostFacade) {
    this.authorize = config.authorize;
    this.host = host;
    // 令牌的环境回落只在构造期解析一次；McpHttp.normalizeHttpConfig 保持纯函数。
    this.config = McpHttp.normalizeHttpConfig({
      ...config,
      token: config.token ?? this.host.env.raw(this.host.auth.tokenEnv) ?? '',
    });
    this.bodyReader = new McpHttpBodyReader(this.config, (...args) => this.respondError(...args));
    this.info = options.serverInfo ?? { name: 'attestkern', version: '0.1.0' };
    this.guard = this.host.auth.create(
      this.config.token,
      McpHttpServer.originAllowlistOf(this.config.corsOrigin),
      // DNS rebinding 防线：Host 白名单跟随实际绑定地址（通配绑定交给 `'*'`）。
      this.host.auth.bindHostAllowList(this.config.host),
    );
    this.transport = new McpSseResponseTransport((frame) => {
      this.host.log.warn('mcp.http.unrouted', { event: frame.event });
    });
    this.mcp = new McpServer({ ...options, host: this.host, transport: this.transport });
    this.http = createServer((request, response) => {
      response.on('error', () => {
        // 客户端提前断开时写响应会触发 'error'；无监听会被 Node 22 升级为
        // uncaughtException 终止进程（httpServer.ts 的同一课）。写失败伴随连接死亡，无需上报。
      });
      void this.handle(request, response);
    });
    // 2026-11-07 审计 P2：limits.json 的 http.maxConnections 此前只作用于应用 HttpServer，
    // MCP 端连接数无上限。Node 原生 maxConnections 在 accept 层生效（超出直接拒绝）。
    // 2026-12-12 CR4：改走 `httpMaxConnections`（配置 > env > 数据默认值），不再只读出厂值。
    this.http.maxConnections = this.host.limits.httpMaxConnections(config.limits);
  }

  /**
   * 启动 HTTP 监听（端口 0 由内核分配）。
   * @returns 实际监听地址（`port` 为真实端口）。
   * @throws Error 非回环绑定且未配令牌时拒绝启动（fail-closed）；监听失败（端口占用/权限/地址不可用）时抛出可行动消息。
   */
  public async listen(): Promise<McpHttpListenAddress> {
    if (!this.host.auth.isLoopback(this.config.host) && this.authorize === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '非回环 MCP 服务需要配置 authorize');
    }
    this.host.auth.assertBindSafe(this.config.host, this.config.token || undefined);
    if (this.http.listening) {
      return Promise.resolve(McpHttp.listenAddressOf(this.http, this.config.host));
    }
    // 端口 0：先取 Fetch 可连接的临时端口（浏览器/Node 客户端对 6000 等坏端口直接拒绝）。
    const port = this.config.port === 0 ? await this.host.ports.acquire(this.config.host) : this.config.port;
    return new Promise<McpHttpListenAddress>((resolve, reject) => {
      const cleanup = (): void => {
        this.http.off('error', onError);
        this.http.off('listening', onListening);
      };
      const onError = (error: unknown): void => {
        cleanup();
        reject(McpHttp.listenFailureOf(this.config, error));
      };
      const onListening = (): void => {
        cleanup();
        resolve(McpHttp.listenAddressOf(this.http, this.config.host));
      };
      this.http.once('error', onError);
      this.http.once('listening', onListening);
      try {
        this.http.listen(port, this.config.host);
      } catch (error) {
        cleanup();
        reject(McpHttp.listenFailureOf(this.config, error));
      }
    });
  }

  /**
   * 关闭服务：先结束全部订阅流（发完成响应），再关 HTTP 服务器。幂等。
   * @returns 关闭完成的 Promise。
   */
  public close(): Promise<void> {
    this.closePromise ??= this.shutdown();
    return this.closePromise;
  }

  /**
   * 请求入口：路径/方法路由 + 顶层异常兜底。
   * @param request 入站请求。
   * @param response 响应对象。
   * @returns 无返回值。
   */
  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      McpHttp.applyCorsHeaders(response, this.config.corsOrigin, McpHttp.headerText(request, 'origin'));
      // 路径先解析：预检也要限定在 MCP 端点，未知路径照旧 404。
      let url: URL;
      try {
        // 平台保证：node:http 解析出的 `request.url` 恒为字符串（请求行必有目标），`?? '/'`
        // 只用于匹配 `string | undefined` 的类型，运行时无来源。
        /* v8 ignore next 1 */
        url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
      } catch {
        this.respondError(response, 400, McpProtocol.ERROR_INVALID_PARAMS, `非法的请求 URL`);
        return;
      }
      if (!McpHttp.matchesHttpPath(url.pathname, this.config.path)) {
        this.respondError(
          response,
          404,
          McpProtocol.ERROR_INVALID_PARAMS,
          `未知路径：${String(url.pathname)}（MCP 端点为 ${String(this.config.path)}）`,
        );
        return;
      }
      // CORS 预检**必须免鉴权**（MCP-3）：浏览器预检不携带凭据；旧实现先鉴权再分支，
      // 带令牌的服务器让所有浏览器 Bearer 客户端在预检阶段就 401。实际请求仍全量鉴权。
      if (request.method === 'OPTIONS') {
        this.respondOptions(response);
        return;
      }
      // 鉴权/来源校验（2026-11-11 审计 P0）：**无条件**调用 `guard.verify`——它内部在
      // 「未配置令牌」时仍执行 Origin + Host 两道防线（DNS rebinding / 跨站页面），
      // 只有令牌环节随 `enabled` 跳过。旧实现写成 `guard.enabled && guard.verify(...)`，
      // 于是默认形态（无令牌、回环绑定）把两道防线一起短路：任意网页都能通过
      // `evil.example` 的 Host 拿到工具列表/资源（配合宽松审批即本机执行）。
      // 兄弟服务端 agui/workbench 都是无条件校验，这里必须一致。
      if (!this.guard.verify({ url: request.url, headers: request.headers })) {
        this.respondError(
          response,
          401,
          McpHttpBodyReader.ERROR_INVALID_REQUEST,
          `unauthorized：需要 Authorization: Bearer <token>（或 ?token=）`,
        );
        return;
      }
      if (request.method === 'GET') {
        this.respondHealth(response);
        return;
      }
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'GET, POST, OPTIONS');
        this.respondError(
          response,
          405,
          McpProtocol.ERROR_INVALID_PARAMS,
          `不支持的 HTTP 方法：${String(request.method)}`,
        );
        return;
      }
      await this.handlePost(request, response);
    } catch (error) {
      this.host.log.warn('mcp.http.request_failed', { message: McpHttpServer.messageOf(error) });
      if (!response.headersSent) {
        this.respondError(response, 500, McpProtocol.ERROR_INTERNAL, `MCP HTTP 内部错误`);
        return;
        // 竞态兜底：headers 已发且未 end 只可能出现在长流写入途中，而 SSE 分支的异常已在
        // `handleListen` 内部捕获并自行收尾；这里只防御未来新增的流式分支。
        /* v8 ignore next 5 */
      }
      if (!response.writableEnded) {
        response.end();
      }
    }
  }

  /**
   * CORS 预检：`204` + 允许方法/头（头已由 `McpHttp.applyCorsHeaders` 写入）。
   * @param response 响应对象。
   * @returns 无返回值。
   */
  private respondOptions(response: ServerResponse): void {
    response.statusCode = 204;
    response.end();
  }

  /**
   * `GET` 健康/能力自述（不承载 JSON-RPC，只用于探活与人工核对）。
   * @param response 响应对象。
   * @returns 无返回值。
   */
  private respondHealth(response: ServerResponse): void {
    this.respondJson(response, 200, {
      status: 'ok',
      transport: 'streamable-http',
      serverInfo: this.info,
      protocolVersions: [...McpProtocol.SUPPORTED_VERSIONS],
      endpoint: this.config.path,
    });
  }

  /**
   * `POST` 主流程：预检 → 读/解析 body → 头一致性 → 分发或 SSE。
   * @param request 入站请求。
   * @param response 响应对象。
   * @returns 无返回值。
   */
  private async handlePost(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.bodyReader.preflightMedia(request, response)) return;
    const accept = McpHttp.headerText(request, 'accept');
    const body = await this.bodyReader.readJsonBody(request, response);
    if (body === undefined) return;
    const messages = this.withCtaHeader(body.messages, request);
    if (messages === undefined) {
      this.respondError(
        response,
        400,
        McpProtocol.ERROR_INVALID_PARAMS,
        `mcp-ctx-isolation 请求头不是合法 JSON 或 base64url(JSON)`,
      );
      return;
    }
    if (this.authorize !== undefined) {
      for (const message of messages) {
        // 结构不可达：`normalizeHttpMessages` 只产出带 `method` 的请求/通知，
        // `'response'` 臂仅用于 `RpcMessage` 联合类型的收窄。
        /* v8 ignore next 1 */
        const operation = 'method' in message ? String(message.method) : 'response';
        if ((await this.authorize(request, {
          protocol: 'mcp', operation, input: message,
        })) !== true) {
          this.respondError(response, 403, McpHttpBodyReader.ERROR_INVALID_REQUEST, 'forbidden');
          return;
        }
      }
    }
    const mismatch = McpHttp.headerMismatchOf(request, messages, body.batch);
    if (mismatch !== undefined) {
      this.respondError(
        response,
        400,
        mismatch.code,
        mismatch.message,
        mismatch.data,
        McpHttpServer.requestIdOf(messages[0]),
      );
      return;
    }
    const first = messages[0];
    if (!body.batch && first !== undefined && McpHttp.isListenRequest(first)) {
      if (McpHttp.metaVersionOf(first) === undefined) {
        this.respondError(
          response,
          400,
          McpProtocol.ERROR_INVALID_PARAMS,
          `subscriptions/listen 需要 2026-07-28 每请求 _meta`,
        );
        return;
      }
      if (!McpHttp.acceptsMediaType(accept, 'text/event-stream')) {
        this.respondError(
          response,
          406,
          McpHttpBodyReader.ERROR_INVALID_REQUEST,
          `subscriptions/listen 要求 Accept 允许 text/event-stream`,
        );
        return;
      }
      await this.handleListen(response, first);
      return;
    }
    if (!body.batch && first && 'method' in first && 'id' in first && first.method === McpProtocol.METHOD_TOOLS_CALL &&
        McpHttp.acceptsMediaType(accept, 'text/event-stream')) {
      const token = McpProgressStream.tokenOf(first.params?.['_meta']);
      if (token !== undefined) {
        const stream = new McpProgressStream(response, token);
        try {
          const reply = await this.dispatchOne(first, stream);
          if (stream.finish(reply)) return;
          if (reply) this.respondJson(response, McpHttp.statusOfRpcMessage(reply), reply);
          else response.writeHead(202).end();
          return;
        } finally {
          stream.close();
        }
      }
    }
    const replies = await this.dispatchAll(messages);
    if (replies.length === 0) {
      response.statusCode = 202;
      response.end();
      return;
    }
    // 2026-11-07 审计 P2：非批量请求此前直接用 `replies[0]`——若服务端在响应前先发了
    // 通知帧（progress/日志），第一帧是 notification，把它当响应写回会让客户端解不出结果。
    // 取第一条「响应帧」（有 id、无 method）。
    const single = body.batch ? undefined : McpHttpServer.firstResponseOf(replies);
    this.respondJson(
      response,
      single === undefined ? 200 : McpHttp.statusOfRpcMessage(single),
      body.batch ? replies : single,
    );
  }

  /**
   * 把 `mcp-ctx-isolation` HTTP 头合并进每条请求的 `_meta.ctxIsolation`。
   * 头值为 JSON 或 base64url(JSON)；请求体已有值时不覆盖（body 优先）。
   * @param messages 归一化消息。
   * @param request 入站请求。
   * @returns 合并后的消息；头非法时为 undefined。
   */
  private withCtaHeader(
    messages: readonly RpcMessage[],
    request: IncomingMessage,
  ): readonly RpcMessage[] | undefined {
    const raw = McpHttp.headerText(request, McpProtocol.HEADER_CTX_ISOLATION);
    if (raw === undefined || raw.trim() === '') return messages;
    const attestation = McpHttpServer.parseCtaHeader(raw);
    if (attestation === undefined) return undefined;
    return messages.map((message) => {
      if (!('method' in message) || !('params' in message)) return message;
      const params = message.params;
      // 结构不可达：`normalizeHttpMessages` 只把对象 `params` 保留在消息上（null/数组/原始值
      // 在信封校验阶段即被拒），此形状复核只服务 `RpcMessage` 联合类型的收窄。
      /* v8 ignore next 1 */
      if (typeof params !== 'object' || params === null || Array.isArray(params)) return message;
      const record = params as Record<string, unknown>;
      const meta = record['_meta'];
      const metaRecord =
        typeof meta === 'object' && meta !== null && !Array.isArray(meta)
          ? (meta as Record<string, unknown>)
          : {};
      if (metaRecord[McpProtocol.META_CTX_ISOLATION] !== undefined) return message;
      return {
        ...message,
        params: {
          ...record,
          _meta: { ...metaRecord, [McpProtocol.META_CTX_ISOLATION]: attestation },
        },
      } as RpcMessage;
    });
  }

  private static parseCtaHeader(raw: string): unknown {
    const decode = (text: string): unknown => {
      try {
        const value = JSON.parse(text) as unknown;
        return typeof value === 'object' && value !== null && !Array.isArray(value)
          ? value
          : undefined;
      } catch {
        return undefined;
      }
    };
    const direct = decode(raw);
    if (direct !== undefined) return direct;
    // base64url 解码对任意字符串不抛：无需 catch（死防御）。
    return decode(Buffer.from(raw, 'base64url').toString('utf8'));
  }

  /**
   * 建立 `subscriptions/listen` 的 SSE 长流：写头 → 登记流 → 投递请求 → 保持连接。
   * @param response 响应对象。
   * @param message listen 请求。
   * @returns 无返回值（连接保持到完成响应或客户端断开）。
   */
  private async handleListen(response: ServerResponse, message: RpcRequest): Promise<void> {
    const id = message.id;
    // 订阅流按协议语义必须以客户端请求 id 为 subscriptionId 路由 ⇒ 无法像普通请求那样
    // 改写成服务端唯一键。同 id 并发订阅时**拒绝后者**（fail-closed）：静默覆盖会让前一条
    // 订阅的帧写进后一条连接。唯一 id 的客户端（正常形态）不受影响；要彻底解耦需
    // 每连接一个 transport，已登记为后续重构项。
    if (this.sse.has(id)) {
      this.respondError(
        response,
        409,
        McpHttpBodyReader.ERROR_INVALID_REQUEST,
        `subscriptions/listen 的请求 id ${String(id)} 已有活跃订阅：请为每条订阅使用唯一 id`,
      );
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    response.flushHeaders();
    let finished = false;
    const finish = (): void => {
      // 竞态兜底：`finish` 的调用点（完成帧/积压/异常）都在同步段内串行，`finished` 一旦置位
      // 后续调用即从各自入口短路；此处幂等判断只防未来新增并发调用点。
      /* v8 ignore next 1 */
      if (finished) return;
      finished = true;
      this.sse.delete(id);
      this.transport.unregisterStream(id);
      if (!response.writableEnded) response.end();
    };
    this.transport.registerStream(id, (frame) => {
      if (finished || response.writableEnded) return;
      response.write(McpSseResponseTransport.encode(frame));
      if (response.writableLength > McpHttpServer.MAX_SSE_BACKLOG_BYTES) {
        // 慢/挂起的订阅者：断开而不是把通知帧无限堆进 ServerResponse 缓冲（2026-11-10 内存审计）。
        this.host.log.warn('mcp.http.sse_backpressure', { requestId: String(id) });
        finish();
        return;
      }
      const parsed = jsonRpc.parse(frame.data);
      if (parsed !== undefined && 'id' in parsed && !('method' in parsed)) {
        finish();
      }
    });
    this.sse.set(id, response);
    response.on('close', () => {
      if (finished) return;
      finished = true;
      this.sse.delete(id);
      this.transport.unregisterStream(id);
      this.transport.deliver({
        jsonrpc: '2.0',
        method: McpProtocol.NOTIFICATION_CANCELLED,
        params: { requestId: id },
      });
    });
    try {
      await this.mcp.handle(message);
    } catch (error) {
      this.host.log.warn('mcp.http.listen_failed', { message: McpHttpServer.messageOf(error) });
      const data = JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: McpProtocol.ERROR_INTERNAL, message: McpHttpServer.messageOf(error) },
      });
      if (!response.writableEnded) response.write(McpSseResponseTransport.encode({ data }));
      finish();
    }
  }

  /**
   * 顺序分发一批消息（保证批量响应顺序与请求一致）。
   * @param messages 入站消息。
   * @returns 有响应的消息（通知不产生响应）。
   */
  private async dispatchAll(messages: readonly RpcMessage[]): Promise<readonly RpcMessage[]> {
    const replies: RpcMessage[] = [];
    for (const message of messages) {
      const reply = await this.dispatchOne(message);
      if (reply !== undefined) replies.push(reply);
    }
    return replies;
  }

  /**
   * 分发单条消息：请求登记临时响应流并等待服务端写完；通知直接投递。
   *
   * **服务端唯一键（2026-10-27 审计收口）**：响应流按**服务端生成的唯一键**登记，
   * 请求 id 在边界改写、响应回写时还原。此前直接用客户端原始 id 登记——大量客户端
   * 每请求都从 `id:1` 重新编号，两个并发 POST 同 id 时后登记者覆盖前者，一方的响应帧
   * 写进另一方（`replies[0]` 变 undefined ⇒ TypeError ⇒ 500）。A2A 传输已用同一模式修复。
   * @param message 入站消息。
   * @returns 响应消息（id 已还原为客户端原始 id）；通知为 undefined。
   */
  private async dispatchOne(message: RpcMessage, progress?: McpProgressStream): Promise<RpcMessage | undefined> {
    if (!('method' in message) || !('id' in message)) {
      await this.mcp.handle(message);
      return undefined;
    }
    // 内部键不可被客户端构造：前缀域保留 + 随机 UUID（旧实现是可预测的 `@srv-<seq>`，
    // 客户端可用同形 id 覆盖别人的流写入器 —— 2026-12-12 CR2 H6）。
    const serverKey: RequestId = `${McpHttp.INTERNAL_STREAM_PREFIX}${randomUUID()}`;
    const replies: RpcMessage[] = [];
    this.transport.registerStream(serverKey, (frame) => {
      const parsed = jsonRpc.parse(frame.data);
      if (parsed !== undefined) replies.push(parsed);
    });
    try {
      await this.mcp.handle({ ...message, id: serverKey }, progress);
    } finally {
      this.transport.unregisterStream(serverKey);
    }
    const reply = replies[0];
    // 结构不可达：`McpServer` 对每个请求都回包（未知方法回 -32601，通知不登记请求流），
    // 本请求流不会写出零帧；`undefined` 只用于类型上对齐「通知不产生响应」。
    /* v8 ignore next 1 */
    if (reply === undefined) return undefined;
    // 响应 id 还原为客户端原始 id（协议要求响应回显请求 id）。
    return { ...reply, id: message.id } as RpcMessage;
  }

  /**
   * 从本请求流收到的消息里取「响应帧」（有 id、无 method）。
   * @param replies 本请求流收到的消息（保持写出顺序）。
   * @returns 响应帧；找不到时回落到首帧（无消息时 undefined，由调用方回 202）。
   */
  private static firstResponseOf(replies: readonly RpcMessage[]): RpcMessage | undefined {
    const response = replies.find((reply) => 'id' in reply && !('method' in reply));
    // 结构不可达：通知帧按 `_meta.subscriptionId` 路由，无订阅 id 的通知走 transport fallback，
    // 本请求流只可能收到服务端针对该 id 的响应帧；回落到首帧只防御未来「按请求分流通知」的实现。
    /* v8 ignore next 1 */
    return response ?? replies[0];
  }

  /**
   * 回 JSON 响应（统一 `application/json; charset=utf-8` + Content-Length）。
   * @param response 响应对象。
   * @param status HTTP 状态码。
   * @param payload JSON 载荷。
   * @returns 无返回值。
   */  private respondJson(response: ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload);
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Length', Buffer.byteLength(body));
    response.end(body);
  }

  /**
   * 回 JSON-RPC 错误（`id` 缺省为 null，符合传输层错误的惯例）。
   * @param response 响应对象。
   * @param status HTTP 状态码。
   * @param code JSON-RPC 错误码。
   * @param message 错误消息。
   * @param data 结构化附加信息（可选）。
   * @param id 关联请求 id（可选；传输层错误为 null）。
   * @returns 无返回值。
   */
  private respondError(
    response: ServerResponse,
    status: number,
    code: number,
    message: string,
    data?: unknown,
    id: number | string | null = null,
  ): void {
    this.respondJson(response, status, {
      jsonrpc: '2.0',
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });
  }

  /**
   * 关闭实现：结束订阅流 → 关闭 HTTP 服务器（并强制断开残留连接，避免 close 悬挂）。
   * @returns 关闭完成的 Promise。
   */
  private async shutdown(): Promise<void> {
    this.mcp.close();
    for (const response of [...this.sse.values()]) {
      if (!response.writableEnded) response.end();
    }
    this.sse.clear();
    if (!this.http.listening) return;
    await new Promise<void>((resolve, reject) => {
      this.http.close((error) => {
        // 竞态：`!this.http.listening` 已在上面短路，`close` 回调只在该监听被外力打断时
        // 带 error；测试无法确定性构造，保留 fail-closed 的 reject 分支。
        /* v8 ignore next 2 */
        if (error === undefined) resolve();
        else reject(error);
      });
      this.http.closeAllConnections();
    });
  }

  /** `corsOrigin` → 鉴权守卫的 Origin 白名单（loopback 哨兵 = 仅回环，旧行为）。 */
  private static originAllowlistOf(corsOrigin: string): readonly string[] {
    if (corsOrigin === McpHttp.CORS_ORIGIN_LOOPBACK_ECHO) return [];
    return [corsOrigin]; // 精确 origin，或 '*'（显式自担风险）
  }

  /** 提取错误信息。
   * @param error 任意抛出值。
   * @returns 人类可读信息。
   */
  private static messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /** 校验失败时尽量保留客户端请求 id，避免响应流 schema 丢失关联。 */
  private static requestIdOf(message: RpcMessage | undefined): number | string | null {
    return message !== undefined && 'id' in message ? message.id : null;
  }
}
